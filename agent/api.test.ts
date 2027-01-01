import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

test(
  "loopback API rejects foreign origins and invalid input, keeps threads independent and refuses duplicate workers",
  { timeout: 30000 },
  async (t) => {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const a = probe.address();
    assert(a && typeof a !== "string");
    await probe[Symbol.asyncDispose]();
    const dir = await mkdtemp(join(tmpdir(), "cdb-api-"));
    const base = "http://127.0.0.1:" + a.port;
    const start = () =>
      spawn(process.execPath, ["--import", "./temporary.ts", "server.ts", "--offline", "--temporary-parent=" + process.pid], {
        env: { ...process.env, BUILDTRACK_DATA: dir, PORT: String(a.port) },
      });
    let child = start();
    child.stderr.pipe(process.stderr);
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill("SIGKILL");
        await exit;
      }
      await rm(dir, { recursive: true, force: true });
    });
    await once(child.stdout, "data");
    const second = start();
    const [status] = await once(second, "exit");
    assert.notEqual(status, 0);
    const { workspaceId } = (await (await fetch(base + "/api")).json()) as {
      workspaceId: string;
    };
    assert.equal(
      (
        await fetch(base + "/api/send", {
          method: "POST",
          headers: { "X-Workspace": "stale" },
        })
      ).status,
      409,
    );
    const post = (path: string, data: unknown) =>
      fetch(base + "/api/" + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Workspace": workspaceId,
        },
        body: JSON.stringify(data),
      });
    assert.equal(
      (
        await fetch(base + "/api", {
          headers: { origin: "https://unrelated.invalid" },
        })
      ).status,
      403,
    );
    assert.equal((await fetch(base + "/runtime.ts")).status, 404);
    for (const bad of [
      null,
      {},
      { id: null, text: " " },
      { id: null, text: "x".repeat(32001) },
      { id: "unknown", text: "test" },
    ])
      assert.equal((await post("send", bad)).status, 400);
    const send = async (text: string) => {
      const res = await post("send", { id: null, text });
      assert.equal(res.status, 200);
      return ((await res.json()) as { id: string }).id;
    };
    const first = await send("lets work on cedar job");
    assert.equal(
      (await post("send", { id: first, text: "Duplicate" })).status,
      400,
    );
    const other = await send("Another thread");
    assert.notEqual(first, other);
    assert.equal((await post("stop", { id: first })).status, 200);
    assert.equal(
      (
        await post("update", {
          id: first,
          title: "Renamed",
          pinned: true,
          settled: true,
        })
      ).status,
      200,
    );
    assert.equal(
      (await post("update", { id: first, title: "Lost", running: true }))
        .status,
      400,
    );
    const { sessions } = (await (await fetch(base + "/api")).json()) as {
      sessions: {
        id: string;
        title: string;
        pinned: boolean;
        settled: boolean;
      }[];
    };
    assert.equal(sessions.length, 2);
    const row = sessions.find((s) => s.id === first);
    assert(row?.settled && row.pinned && row.title === "Renamed");
    assert.equal(sessions.find((s) => s.id === other)?.settled, false);
    const crashed = once(child, "exit");
    child.kill("SIGKILL");
    await crashed;
    child = start();
    await once(child.stdout, "data");
    for (let i = 0; i < 80; i++) {
      const recovered = (await (await fetch(base + "/api")).json()) as {
        workspaceId: string;
        sessions: {
          id: string;
          running: boolean;
          links: string[];
          messages: { text: string }[];
        }[];
      };
      assert.equal(recovered.workspaceId, workspaceId);
      assert.deepEqual(recovered.sessions.find((s) => s.id === first)?.links, [
        "demo-job-1",
      ]);
      const ongoing = recovered.sessions.find((s) => s.id === other);
      assert(ongoing);
      if (!ongoing.running) {
        assert.equal(ongoing.messages.length, 2);
        assert.match(ongoing.messages[1].text, /Another thread/);
        const recipe = {
          title: "Weekly bids",
          prompt: "Group by trade after five business days. Stop at drafts.",
          inputs: ["Job"],
        };
        const saved = (await (
          await post("workflows", { action: "save", ...recipe })
        ).json()) as { id: string; revision: number };
        const input = {
          id: null,
          workflow: saved.id,
          revision: saved.revision,
          submission: crypto.randomUUID(),
          text: recipe.prompt + " Job: Demo 2",
        };
        assert.equal(
          (await post("send", { ...input, revision: 0 })).status,
          400,
        );
        const result = (await (await post("send", input)).json()) as {
          id: string;
        };
        assert.ok(result.id);
        assert.deepEqual(await (await post("send", input)).json(), result);
        assert.equal(
          (
            await post("workflows", {
              action: "save",
              ...recipe,
              ...saved,
              title: "Updated",
            })
          ).status,
          200,
        );
        assert.equal((await post("stop", result)).status, 200);
        for (let j = 0; j < 50; j++) {
          const data = (await (await fetch(base + "/api")).json()) as {
            sessions: {
              id: string;
              workflowRun: { outcome: string; revision: number };
            }[];
          };
          const run = data.sessions.find(
            (s) => s.id === result.id,
          )!.workflowRun;
          assert.equal(run.revision, 1);
          if (run.outcome === "stopped") break;
          assert.ok(j < 49, run.outcome);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail("Interrupted conversation did not resume");
  },
);

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

test(
  "a killed launcher releases its temporary gateway port",
  { timeout: 20000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "gateway-test-"));
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    assert(address && typeof address === "object");
    await probe[Symbol.asyncDispose]();
    const launcher = spawn(
      process.execPath,
      [
        "-e",
        `
    const child = require("node:child_process").spawn(process.execPath,
      ["--import", "./temporary.ts", "team.ts", "--offline", "--temporary-parent=" + process.pid],
      {stdio: ["ignore", "pipe", "inherit"]});
    child.stdout.once("data", () => console.log(child.pid));
  `,
      ],
      {
        env: {
          ...process.env,
          PORT: String(address.port),
          BUILDTRACK_TEAM: root,
          BUILDTRACK_OPERATIONS: join(root, "procedures"),
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let pid = 0;
    t.after(async () => {
      launcher.kill();
      if (pid) {
        try {
          process.kill(pid);
        } catch {}
      }
      await rm(root, { recursive: true, force: true });
    });
    const [data] = await once(launcher.stdout, "data");
    pid = Number(String(data).trim());
    assert(pid > 1);
    launcher.kill("SIGKILL");
    await once(launcher, "exit");
    for (let i = 0; i < 50; i++) {
      await delay(100);
      try {
        process.kill(pid, 0);
      } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
        pid = 0;
        return;
      }
    }
    assert.fail("gateway survived its launcher");
  },
);

test(
  "cleanup stops only registered servers in the selected checkout",
  { timeout: 15000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "gateway-stop-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await copyFile(
      join(import.meta.dirname, "temporary.ts"),
      join(root, "temporary.ts"),
    );
    const launch = (managed: boolean) => {
      const code = "console.log('ready'); setInterval(() => {}, 1000)";
      const args = managed
        ? [
            "--import",
            "./temporary.ts",
            "-e",
            code,
            "--",
            "--temporary-parent=" + process.pid,
          ]
        : ["-e", code];
      const child = spawn(process.execPath, args, { cwd: root });
      t.after(() => {
        child.kill();
      });
      return child;
    };
    const managed = launch(true);
    const persistent = launch(false);
    await Promise.all(
      [managed, persistent].map((child) => once(child.stdout, "data")),
    );
    const exited = once(managed, "exit");
    const result = spawn(process.execPath, ["temporary.ts", "--stop"], {
      cwd: root,
    });
    const [status] = await once(result, "exit");
    assert.equal(status, 0);
    await exited;
    assert.equal(persistent.exitCode, null);
    assert.equal(persistent.signalCode, null);
  },
);

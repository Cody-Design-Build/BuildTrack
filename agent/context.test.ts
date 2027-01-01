import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";

test(
  "Job context is optional, editable and searchable across active and settled sessions",
  { timeout: 60_000 },
  async (t) => {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    assert(address && typeof address === "object");
    await probe[Symbol.asyncDispose]();
    const base = "http://127.0.0.1:" + address.port;
    const dir = await mkdtemp(join(tmpdir(), "cdb-context-"));
    await mkdir(join(dir, "procedures/workflows"), { recursive: true });
    await writeFile(
      join(dir, "procedures/workflows/catalog.json"),
      JSON.stringify({
        version: 1,
        workflows: [
          {
            id: "linked",
            title: "Linked job",
            prompt: "Review",
            context: ["job"],
          },
          {
            id: "live",
            title: "Live lookup",
            prompt: "Look up",
            requires: ["buildtrack"],
          },
        ],
      }),
    );
    const server = spawn(process.execPath, ["--import", "./temporary.ts", "server.ts", "--offline", "--temporary-parent=" + process.pid], {
      env: {
        ...process.env,
        BUILDTRACK_DATA: dir,
        PORT: String(address.port),
        BUILDTRACK_OPERATIONS: join(dir, "procedures"),
      },
    });
    server.stderr.pipe(process.stderr);
    t.after(async () => {
      if (server.exitCode === null && server.signalCode === null) {
        const done = once(server, "exit");
        server.kill("SIGKILL");
        await done;
      }
      await rm(dir, { recursive: true, force: true });
    });
    await Promise.race([
      once(server.stdout, "data"),
      once(server, "exit").then(() => assert.fail("Server startup failed")),
    ]);
    const browser = await chromium.launch({
      executablePath:
        process.env.CHROMIUM_PATH ??
        (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(9000);
    const el = (selector: string) => page.locator(selector);
    const snapshot = async () => (await page.request.get(base + "/api")).json();
    const { directory, workspaceId } = await snapshot();
    assert.equal(directory.status, "demo");
    const post = (path: string, data: unknown) =>
      page.request.post(base + "/api/" + path, {
        data,
        headers: { "x-workspace": workspaceId },
      });
    const bad = "record-not-in-directory";
    for (const response of [
      await post("send", { id: null, text: "Unapproved", links: [bad] }),
      await post("brief", { id: bad }),
      await post("send", { id: null, text: "Review", workflow: "linked" }),
      await post("send", { id: null, text: "Look up", workflow: "live" }),
      await post("send", { id: null, text: "Missing", workflow: "unknown" }),
    ]) {
      assert([400, 404].includes(response.status()));
    }
    assert.equal((await snapshot()).sessions.length, 0);
    await page.goto(base);
    const composer = el("#message");
    await composer.fill("General field notes");
    const starter = el("#ideas button").filter({ hasText: "Linked job" });
    assert.equal(await starter.isVisible(), false);
    await el("#send").click();
    await el("button.export").waitFor();
    await el("#new").click();

    const draft = "Compare the two electrical proposals.";
    await composer.fill(draft);
    const record = (name: string) =>
      el("#records button").filter({ hasText: new RegExp("^" + name) });
    const chip = (name: string) =>
      el("#links button").filter({ hasText: name });
    await el("#context").click();
    await el("#jobs").click();
    await el("#recordSearch").fill("Cedar");
    await record("Cedar House").click();
    await el("#recordSearch").fill("Maple");
    await record("Maple Addition").click();
    await el("#recordSearch").fill("");
    await el("#vendors").click();
    await record("Pine Electric").click();
    await el("#customers").click();
    await record("Rowan Lee").click();
    await el("#saveLinks").click();
    await chip("Rowan Lee").waitFor();
    await starter.waitFor();
    await starter.click();
    assert.match(await composer.inputValue(), /Review/);
    await composer.fill(draft);
    assert.equal(
      await el("#ideas button").filter({ hasText: "Live lookup" }).isVisible(),
      false,
    );
    assert.equal(await el("#links button").count(), 4);
    await el("#context").click();
    await el("#jobs").click();
    await record("Cedar House").click();
    await el("#cancelLinks").click();
    assert.equal(await el("#links button").count(), 4);
    assert.equal(await composer.inputValue(), draft);

    await el("#brief").click();
    await el("#briefText").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await composer.inputValue(), draft);
    await el("#brief").click();
    await el("#reviewJob").selectOption("demo-job-2");
    await page.waitForFunction(() =>
      document
        .querySelector<HTMLTextAreaElement>("#briefText")
        ?.value.includes("Maple Addition"),
    );
    const edited = "Edited brief for sheet A2";
    await el("#briefText").fill(edited);
    await el("#insertBrief").click();
    assert((await composer.inputValue()).includes(draft));
    assert((await composer.inputValue()).includes(edited));
    assert.equal((await snapshot()).sessions.length, 1);
    const sent = page.waitForResponse(base + "/api/send");
    await el("#send").click();
    assert.equal((await sent).request().postDataJSON().workflow, "linked");
    await el("button.export").waitFor();
    const title = "Compare the two electrical proposals";
    const linked = el("#sessions button.session").filter({ hasText: title });
    await linked.waitFor();
    assert.match(
      await linked.locator(".subtitle").innerText(),
      /Cedar House.*Pine Electric.*\+2/,
    );
    const id = page.url().split("#")[1];
    const thread = async () => {
      const state = await snapshot();
      return state.sessions.find((s: { id: string }) => s.id === id);
    };
    assert.equal((await thread()).title, title);
    assert((await el("#messages article.user").innerText()).includes(draft));
    const links = [
      "demo-job-1",
      "demo-job-2",
      "demo-vendor-1",
      "demo-customer-1",
    ];
    assert.deepEqual((await thread()).links.toSorted(), links.toSorted());
    assert.equal((await post("update", { id, links: [bad] })).status(), 400);
    assert.deepEqual((await thread()).links.toSorted(), links.toSorted());
    await el("#group").click();
    for (const name of ["Cedar House", "Maple Addition", "General"])
      await el("#sessions h3").filter({ hasText: name }).waitFor();
    assert.equal(await linked.count(), 2);
    await el("#group").click();
    await el("#settle").click();
    await el('#settled[aria-pressed="true"]').waitFor();
    for (const name of [
      "Cedar House",
      "Maple Addition",
      "Pine Electric",
      "Rowan Lee",
    ]) {
      await el("#search").fill(name);
      assert.equal(await linked.count(), 1);
    }
    await el("#search").fill("");
    await page.reload();
    await chip("Maple Addition").click();
    await chip("Maple Addition").waitFor({ state: "detached" });
    await el("#search").fill("Maple Addition");
    assert.equal(await linked.count(), 0);
    await el("#search").fill("Pine Electric");
    await linked.waitFor();
    assert.equal((await thread()).links.length, 3);
    assert((await thread()).settled);
    assert((await el("#messages article.user").innerText()).includes(edited));
    await page.setViewportSize({ width: 390, height: 844 });
    await el("#context").click();
    await record("Maple Addition").click();
    await el("#saveLinks").click();
    await el("#picker").waitFor({ state: "hidden" });
    await chip("Maple Addition").waitFor();
    assert.deepEqual((await thread()).links.toSorted(), links.toSorted());
    // A failed read must not lock editing a separate, private decision.
    await page.route("**/api/brief", (route) => route.abort(), { times: 1 });
    await el("#brief").click();
    await el("#reviewError").waitFor();
    await el("#closeReview").click();
    await el("#decision").click();
    await el("#actor").fill("Site lead");
    await el("#when").fill("2026-01-03");
    await el("#source").fill("Job walk");
    await el("#evidence").fill("Sheet A2, detail 4");
    await el("#statement").fill("   ");
    await el("#reviewDecision").click();
    await el("#reviewError").waitFor();
    await el("#statement").fill(
      "Verify the threshold height before fabrication",
    );
    await el("#reviewDecision").click();
    assert(await el("#briefText").isEditable());
    assert(await el("#insertBrief").isEnabled());
    const preview = await el("#briefText").inputValue();
    for (const term of [
      "Site lead",
      "Job walk",
      "Sheet A2",
      "Verify the threshold",
    ])
      assert(preview.includes(term), "Decision preview must include " + term);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await el("#insertBrief").click();
    assert((await composer.inputValue()).includes("Verify the threshold"));
    assert.equal(
      (await thread()).messages.length,
      2,
      "the decision remains an unsent draft",
    );
    assert.deepEqual(errors, []);
  },
);

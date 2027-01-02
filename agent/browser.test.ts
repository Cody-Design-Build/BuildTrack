import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

async function localAddress() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert(address && typeof address === "object");
  await probe[Symbol.asyncDispose]();
  return new URL("http://127.0.0.1:" + address.port);
}

async function stop(server: ChildProcess) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exit = once(server, "exit");
  server.kill();
  const timer = setTimeout(() => server.kill("SIGKILL"), 3000);
  try {
    await exit;
  } finally {
    clearTimeout(timer);
  }
}

test(
  "a desktop session survives refresh, stop and restart and reopens on a phone",
  { timeout: 60_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "cdb-browser-"));
    const url = await localAddress();
    const start = () =>
      spawn(process.execPath, ["--import", "./temporary.ts", "server.ts", "--offline", "--temporary-parent=" + process.pid], {
        env: { ...process.env, BUILDTRACK_DATA: dir, PORT: url.port },
        stdio: "inherit",
      });
    let server = start();
    t.after(async () => {
      await stop(server);
      await rm(dir, { recursive: true, force: true });
    });
    async function ready() {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && server.exitCode === null) {
        const res = await fetch(new URL("/api", url)).catch(() => null);
        if (res?.ok) return;
        await delay(100);
      }
      assert.fail("Offline server did not become ready");
    }
    await ready();
    const browser = await chromium.launch({
      executablePath:
        process.env.CHROMIUM_PATH ??
        (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    });
    t.after(() => browser.close());
    const errors: string[] = [];
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", (err) => errors.push(err.message));
    // Hold the full directory while the personal workspace becomes usable.
    const release = Promise.withResolvers<void>();
    await page.route(
      "**/api",
      async (route) => {
        if (route.request().headers()["x-defer-directory"]) {
          await route.fulfill({
            response: await route.fetch({
              url: new URL("/api/activity", url).href,
            }),
          });
        } else {
          await release.promise;
          await route.continue();
        }
      },
      { times: 2 },
    );
    await page.goto(url.href);
    await page.locator("#message:enabled").waitFor();
    assert.ok(await page.locator("#context").isDisabled());
    release.resolve();
    await page.locator("#context:enabled").waitFor();
    await page.locator("#model").filter({ hasNotText: "Connecting" }).waitFor();
    assert.equal(await page.locator("#manageSkills").isVisible(), false);
    await page.locator("#workflows").click();
    await page.locator("#createWorkflow").click();
    await page.locator("#recipe [name=title]").fill("Weekly Bid Follow-Up");
    await page.locator("#recipe [name=inputs]").fill("Job");
    await page
      .locator("#recipe [name=prompt]")
      .fill("After five business days, group by trade.");
    await page
      .locator("#recipe [name=completion]")
      .fill("Stop at email drafts.");
    await page.locator("#recipe [name=favorite]").check();
    await page.getByRole("button", { name: "Save privately" }).click();
    await page
      .locator("#workflowRows")
      .getByRole("button", { name: "Start", exact: true })
      .first()
      .click();
    await page.locator("#workflowFields input").fill("Synthetic project");
    await page.locator("#workflowInputs button").last().click();
    assert.match(
      await page.locator("#message").inputValue(),
      /five business days.*Stop at email drafts.*Synthetic project/s,
    );
    await page.locator("#message").fill("");
    const admin = await browser.newPage({
      viewport: { width: 1000, height: 750 },
    });
    admin.setDefaultTimeout(3500);
    await admin.route("**/api", async (route) =>
      route.fulfill({
        response: await route.fetch(),
        headers: {
          "X-Employee": "admin@example.org",
          "X-Codex": "personal",
          "Content-Type": "application/json",
        },
      }),
    );
    await admin.route("**/auth/me", (route) =>
      route.fulfill({
        json: { username: "admin@example.org", manageCatalog: true },
      }),
    );
    await admin.route("**/api/admin/catalog", (route) =>
      route.fulfill({
        headers: { "X-Employee": "admin@example.org" },
        json: {
          skills: [
            {
              id: "humanizer",
              title: "Natural writing",
              description: "Draft",
              instructions: "<b>Plain text</b>",
              source: "Only my source",
              dependencies: [],
              references: [],
            },
          ],
          workflows: [
            {
              id: "write",
              title: "Write letter",
              skill: "humanizer",
              prompt: "Write",
            },
          ],
          actor: "admin-id",
          release: { enabled: true, head: "base", history: [] },
          drafts: [],
          excluded: [{ id: "blocked", reason: "Unavailable skill" }],
        },
      }),
    );
    await admin.goto(url.href);
    await admin.locator("#manageSkills").click();
    await admin
      .locator("#catalogRows summary")
      .filter({ hasText: "Natural writing" })
      .click();
    await admin
      .locator("#skillSettings pre")
      .filter({ hasText: "<b>Plain text</b>" })
      .waitFor();
    await admin.route("**/api/admin/drafts", (route) => {
      assert.equal(route.request().headers()["x-buildtrack-user"], "admin-id");
      assert.deepEqual(route.request().postDataJSON(), {
        id: "humanizer",
        markdown: "Private version",
        revision: 0,
      });
      return route.fulfill({
        headers: { "X-Employee": "admin@example.org" },
        json: { id: "humanizer", revision: 1 },
      });
    });
    await admin.getByRole("button", { name: "Edit private draft" }).click();
    assert.equal(
      await admin.locator("#draftText").inputValue(),
      "Only my source",
    );
    await admin.locator("#draftText").fill("Private version");
    await admin.locator("#saveDraft").click();
    await admin.locator("#draftEditor").waitFor({ state: "hidden" });
    await admin.route("**/api/admin/drafts/humanizer/1", (route) =>
      route.fulfill({
        headers: { "X-Employee": "admin@example.org" },
        json: { markdown: "Private version" },
      }),
    );
    await admin.getByText("humanizer · v1").click();
    await admin.locator("#saveDraft:enabled").waitFor();
    assert.equal(
      await admin.locator("#draftText").inputValue(),
      "Private version",
    );
    await admin.route("**/api/admin/drafts", (route) =>
      route.fulfill({ status: 409, json: { error: "Conflict" } }),
    );
    await admin.route("**/api/admin/drafts/test", (route) =>
      route.fulfill({
        headers: { "X-Employee": "admin@example.org" },
        json: { revision: 1, head: "base", guidance: "Effective test policy" },
      }),
    );
    await admin.locator("#testDraft").click();
    await admin.locator("#publishDraft").waitFor();
    assert.equal(
      await admin.locator("#testResult").textContent(),
      "Effective test policy",
    );
    await admin.locator("#draftText").fill("Keep edits");
    assert.equal(await admin.locator("#publishDraft").isVisible(), false);
    await admin.locator("#saveDraft").click();
    await admin
      .locator("#draftStatus")
      .filter({ hasText: "newer draft" })
      .waitFor();
    assert.equal(await admin.locator("#draftText").inputValue(), "Keep edits");
    admin.once("dialog", (dialog) => dialog.accept());
    await admin.locator("#cancelDraft").click();
    await admin.locator("#newDraft").click();
    await admin.locator("#draftFile").setInputFiles({
      name: "SKILL.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# New skill"),
    });
    await admin.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>("#draftText")?.value ===
        "# New skill",
    );
    await admin.locator("#draftEditor summary").click();
    assert.equal(
      await admin.locator("#draftPreview").innerText(),
      "# New skill",
    );
    admin.once("dialog", (dialog) => dialog.accept());
    await admin.locator("#cancelDraft").click();
    await admin.locator("#filterCatalog").fill("blocked");
    assert.match(
      await admin.locator("#skillSettings").innerText(),
      /Unavailable skill/,
    );
    await admin.locator("#closeCatalog").click();
    await admin.route("**/api/admin/catalog", (route) =>
      route.fulfill({ status: 403, json: { error: "Revoked" } }),
    );
    await admin.locator("#manageSkills").click();
    await admin
      .locator("#catalogStatus")
      .filter({ hasText: "unavailable" })
      .waitFor();
    assert.equal(await admin.locator("#catalogRows").textContent(), "");
    await admin.close();
    const composer = page.locator("#message");
    const stopButton = page.locator('#send[aria-label="Stop"]');
    const sendButton = page.locator('#send[aria-label="Send"]');
    const answer = page.locator("#messages article.assistant").first();
    const prompt = "Review the framing plan";
    await composer.fill(prompt);
    const details = page.locator("#details");
    const bounds = await details.boundingBox();
    assert.equal(bounds?.y, 0);
    assert.equal(bounds?.height, page.viewportSize()?.height);
    await page.locator("#filesTab").click();
    await page.setViewportSize({ width: 980, height: 720 });
    await page.locator("#compose #context").waitFor();
    assert.ok(await details.isHidden());
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator("#filesPane").waitFor();
    assert.ok(await page.locator("#filesPane").isVisible());
    await page.locator("#filesTab").press("ArrowLeft");
    assert.ok(await details.locator("#context").isVisible());
    await page.locator("#toggleDetails").click();
    assert.ok(await page.locator("#compose #context").isVisible());
    await page.locator("#toggleDetails").click();
    assert.equal(await composer.inputValue(), prompt);
    const apps = page.getByRole("button", { name: "Switch apps" });
    await apps.click();
    const buildTrack = page.locator("#apps a");
    await buildTrack.waitFor();
    assert.equal((await buildTrack.innerText()).trim(), "BuildTrack Surface");
    const base = page.getByRole("button", {
      name: "BuildTrack Base Coming soon",
    });
    assert.ok(await base.isDisabled());
    assert.equal(
      await buildTrack.getAttribute("href"),
      "http://localhost:5173/",
    );
    await page.keyboard.press("Escape");
    await buildTrack.waitFor({ state: "hidden" });
    assert.equal(await composer.inputValue(), prompt);
    await page.route("**/api/send", (route) => route.abort(), { times: 1 });
    await composer.press("Enter");
    await page.locator("#notice").waitFor();
    assert.equal(await composer.inputValue(), prompt);
    await composer.press("Enter");
    await stopButton.waitFor();
    await answer.filter({ hasText: /Offline/ }).waitFor();
    const partial = await answer.innerText();
    await composer.fill("Double-check the opening");
    await sendButton.waitFor();
    assert(
      (await answer.innerText()).length > partial.length,
      "reply grew while streaming",
    );
    assert.equal(await composer.inputValue(), "Double-check the opening");
    const reply = await answer.innerText();
    await page.reload();
    await answer.waitFor();
    assert.equal(await answer.innerText(), reply);
    assert.equal(await composer.inputValue(), "Double-check the opening");

    await page.locator("#rename").click();
    await page.locator("#name").fill("Framing review");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const first = page
      .locator("#sessions button.session")
      .filter({ hasText: "Framing review" });
    await first.waitFor();
    await page.locator("#pin").click();
    await page.locator('#pin[aria-label="Unpin"]').waitFor();
    await page.locator("#new").click();
    assert.equal(await composer.inputValue(), "");
    await composer.fill("Review the roof");
    await sendButton.click();
    await stopButton.click();
    await sendButton.waitFor();
    await page.locator("#problem").filter({ hasText: "Stopped" }).waitFor();
    await first.click();
    assert.equal(await composer.inputValue(), "Double-check the opening");
    assert.equal(await answer.innerText(), reply);
    await page.locator("#title").click();
    await page.keyboard.press("/");
    await page.keyboard.type("framing");
    assert.equal(await page.locator("#sessions button.session").count(), 1);
    await page.locator("#search").fill("");
    await page.locator("#settle").click();
    await page.locator('#settled[aria-pressed="true"]').waitFor();
    await page.locator("#active").click();
    await first.waitFor({ state: "hidden" });
    await page.locator("#settled").click();
    await first.waitFor();
    await page.close();

    await stop(server);
    server = start();
    await ready();
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    phone.on("pageerror", (err) => errors.push(err.message));
    phone.setDefaultTimeout(8000);
    await phone.goto(url.href);
    assert.ok(await phone.locator("#details").isHidden());
    assert.ok(await phone.locator("#compose #context").isVisible());
    await phone.locator("#menu").tap();
    await phone.locator("#switchApps").tap();
    await phone.locator("#apps a").waitFor();
    await phone.getByRole("button", { name: "BuildTrack Agent" }).tap();
    await phone.locator("#apps").waitFor({ state: "hidden" });
    await phone.locator("#settled").tap();
    await phone
      .locator("#sessions button.session")
      .filter({ hasText: "Framing review" })
      .tap();
    await phone.locator("#messages article.user").waitFor();
    assert.equal(
      await phone.locator("#messages article.assistant").innerText(),
      reply,
    );
    assert.equal(await phone.locator("#message").inputValue(), "");
    assert(
      await phone.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await phone.locator("#settle").tap();
    await phone.locator("#settle").filter({ hasText: "Settle" }).waitFor();
    await phone.locator("#message").fill("Door <img src=x> size?");
    await phone.locator("#send").tap();
    await phone
      .locator("#messages article.user")
      .nth(1)
      .filter({ hasText: "<img src=x>" })
      .waitFor();
    assert.equal(await phone.locator("#messages img").count(), 0);
    await phone.locator('#send[aria-label="Stop"]').tap();
    await phone.locator('#send[aria-label="Send"]').waitFor();
    assert.deepEqual(errors, []);
  },
);

test("old Agent tabs forward to BuildTrack without forwarding private drafts", async (t) => {
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH ??
      (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const old = "https://ai.example.test";
  const target = "https://app.example.test/agent";
  const files = new Map([
    ["/", "index.html"],
    ["/login", "access.html"],
    ["/codex", "access.html"],
    ["/app.js", "app.js"],
    ["/context.js", "context.js"],
    ["/access.js", "access.js"],
  ]);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin + url.pathname === target)
      return route.fulfill({ body: "BuildTrack", contentType: "text/html" });
    const file = files.get(url.pathname);
    if (url.origin === old && file)
      return route.fulfill({ path: join("web", file) });
    return route.abort();
  });
  for (const path of ["/login", "/codex", "/"]) {
    await page.goto(old + path + "#example", { waitUntil: "commit" });
    await page.waitForURL(target + "#example", { timeout: 5000 });
  }
  await page.goto(old + "/login#access_token=synthetic", {
    waitUntil: "commit",
  });
  await page.waitForURL(target, { timeout: 5000 });
  await page.addInitScript(() => {
    if (location.origin !== "https://ai.example.test") return;
    sessionStorage.setItem("cdb.workspace", "demo");
    sessionStorage.setItem("cdb.draft.demo.new", "Unsent note");
  });
  const loading = page.waitForRequest((r) => r.url().startsWith(old + "/api"), {
    timeout: 5000,
  });
  await page.goto(old);
  await loading;
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("cdb.draft.demo.new")),
    "Unsent note",
  );
});

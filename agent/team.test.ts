import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, type Page } from "playwright";
import { workerSandboxPath } from "./workers.ts";

test(
  "Employee workspaces keep drafts and files private across two devices, sign-out, revocation and restart",
  { timeout: 90_000 },
  async (t) => {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    assert(address && typeof address === "object");
    await probe[Symbol.asyncDispose]();
    const base = "http://127.0.0.1:" + address.port;
    const root = await mkdtemp(join(tmpdir(), "cdb-team-test-"));
    const env = {
      ...process.env,
      PORT: String(address.port),
      BUILDTRACK_TEAM: root,
      BUILDTRACK_OPERATIONS: join(root, "procedures"),
    };
    const password = crypto.randomUUID();
    const replacement = crypto.randomUUID();
    function account(action: string, username: string, input = "") {
      const result = spawnSync(
        process.execPath,
        ["accounts.ts", action, username],
        { env, input: input + "\n", encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
    }
    account("add", "field", password);
    account("add", "office", password);
    const start = () => {
      const gateway = spawn(process.execPath, ["--import", "./temporary.ts", "team.ts", "--offline", "--temporary-parent=" + process.pid], {
        env,
      });
      gateway.stderr.pipe(process.stderr);
      return gateway;
    };
    let server = start();
    async function ready() {
      await Promise.race([
        once(server.stdout, "data"),
        once(server, "exit").then(() =>
          assert.fail("Team gateway exited during startup"),
        ),
      ]);
    }
    async function stop() {
      if (server.exitCode !== null || server.signalCode !== null) return;
      const done = once(server, "exit");
      server.kill();
      await done;
    }
    t.after(async () => {
      await stop();
      await rm(root, { recursive: true, force: true });
    });
    await ready();
    const browser = await chromium.launch({
      executablePath:
        process.env.CHROMIUM_PATH ??
        (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    });
    t.after(() => browser.close());
    const errors: string[] = [];
    async function device(phone = false) {
      const context = await browser.newContext(
        phone
          ? {
              viewport: { width: 390, height: 844 },
              isMobile: true,
              hasTouch: true,
            }
          : {},
      );
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      page.on("pageerror", (e) => errors.push(e.message));
      return page;
    }
    async function login(page: Page, user: string, secret = password) {
      await page.goto(base + "/");
      await page.locator("#username").fill(user);
      await page.locator("#password").fill(secret);
      await page.locator("#login").click();
      await page
        .locator("#model")
        .filter({ hasNotText: "Connecting" })
        .waitFor();
      assert.equal(await page.locator("#identity").textContent(), user);
    }
    async function snapshot(page: Page) {
      const res = await page.request.get(base + "/api");
      assert.equal(res.status(), 200);
      return res.json();
    }
    function post(page: Page, path: string, data: unknown, workspace: string) {
      return page.request.post(base + "/api/" + path, {
        headers: { origin: base, "x-workspace": workspace },
        data,
      });
    }
    const desk = await device();
    const phone = await device(true);
    const office = await device();
    assert.equal((await desk.request.get(base + "/api")).status(), 401);
    await login(desk, "field");
    assert.equal(
      (
        await desk.request.get(base + "/api", {
          headers: { origin: "https://unrelated.invalid" },
        })
      ).status(),
      403,
    );
    assert(
      (await desk.context().cookies()).some(
        (cookie) => cookie.httpOnly && cookie.sameSite === "Strict",
      ),
    );
    const photo = await desk.screenshot({
      type: "jpeg",
      clip: { x: 0, y: 0, width: 80, height: 80 },
    });
    await desk.locator("#files").setInputFiles({
      name: "opening.jpg",
      mimeType: "image/jpeg",
      buffer: photo,
    });
    const text = "Private doorway inspection";
    await desk.locator("#message").fill(text);
    const sent = desk.waitForResponse(base + "/api/send");
    await desk.locator("#send").click();
    const response = await sent;
    assert.equal(response.status(), 200, await response.text());
    await desk.locator("button.export").waitFor();
    await desk.locator("#pin").click();
    await desk.locator('#pin[aria-label="Unpin"]').waitFor();
    await desk.locator("#message").fill("Unsent notes for this device");
    const field = await snapshot(desk);
    const [thread] = field.sessions;
    const receipt = { id: thread.id, file: thread.messages[0].files[0].id };
    assert(thread.pinned);
    await login(phone, "field");
    await phone.locator("#menu").tap();
    await phone
      .locator("#sessions button.session")
      .filter({ hasText: text })
      .tap();
    assert.equal(await phone.locator("#message").inputValue(), "");
    const original = await post(phone, "file", receipt, field.workspaceId);
    assert.equal(original.status(), 200);
    assert((await original.body()).equals(photo));
    await phone.locator("#settle").tap();
    await desk.locator("#settle").filter({ hasText: "Reopen" }).waitFor();

    // Before the office signs in the only direct gateway child is the field worker.
    assert(server.pid);
    const children =
      "/proc/" + server.pid + "/task/" + server.pid + "/children";
    const pid = Number((await readFile(children, "utf8")).trim());
    assert(Number.isSafeInteger(pid) && pid > 1);
    await login(office, "office");
    const other = await snapshot(office);
    assert.notEqual(other.workspaceId, field.workspaceId);
    assert.equal(other.sessions.length, 0);
    assert.equal(
      (await post(office, "file", receipt, other.workspaceId)).status(),
      404,
    );
    assert.equal(
      (
        await post(
          office,
          "update",
          { id: thread.id, title: "Unauthorized" },
          other.workspaceId,
        )
      ).status(),
      400,
    );
    assert.equal(
      (
        await post(
          office,
          "send",
          { id: null, text: "Stale draft" },
          field.workspaceId,
        )
      ).status(),
      409,
    );
    assert.equal((await snapshot(office)).sessions.length, 0);

    // Kill only our disposable worker and let the desktop reconnect through the gateway.
    const command = (await readFile("/proc/" + pid + "/cmdline", "utf8")).split(
      "\0",
    );
    assert(
      command[0] === workerSandboxPath() &&
        command.some((arg) => arg.startsWith(join(root, "employees") + "/")),
    );
    process.kill(pid, "SIGKILL");
    assert.deepEqual((await snapshot(office)).sessions, []);
    await desk.waitForResponse((r) => r.url() === base + "/api" && r.ok());
    assert(
      !(await readFile(children, "utf8"))
        .trim()
        .split(/\s+/)
        .includes(String(pid)),
    );
    assert.equal((await snapshot(desk)).sessions[0].title, text);
    assert(
      (
        await (await post(phone, "file", receipt, field.workspaceId)).body()
      ).equals(photo),
    );

    // Sign out in a second tab sharing the desktop cookie. The original tab must stop displaying private data.
    const prior = await browser.newContext({
      storageState: await desk.context().storageState(),
    });
    const sibling = await desk.context().newPage();
    await sibling.goto(base);
    await sibling.locator("#logout").click();
    await desk.locator("#username").waitFor();
    assert.equal((await desk.request.get(base + "/api")).status(), 401);
    assert.equal((await prior.request.get(base + "/api")).status(), 401);
    await prior.close();
    assert.equal((await snapshot(phone)).sessions[0].title, text);
    await login(desk, "office");
    assert.equal(await desk.locator("#message").inputValue(), "");
    assert(!(await desk.locator("body").innerText()).includes(text));
    await sibling.close();

    const previousPhone = await browser.newContext({
      storageState: await phone.context().storageState(),
    });
    account("disable", "field");
    assert.equal(
      (await post(phone, "file", receipt, field.workspaceId)).status(),
      401,
    );
    await phone.locator("#username").waitFor();
    account("enable", "field");
    assert.equal(
      (await previousPhone.request.get(base + "/api")).status(),
      401,
    );
    await previousPhone.close();
    assert.equal((await phone.request.get(base + "/api")).status(), 401);
    await login(phone, "field");
    account("reset", "field", replacement);
    assert.equal((await phone.request.get(base + "/api")).status(), 401);
    await phone.locator("#username").waitFor();
    assert.equal((await snapshot(desk)).sessions.length, 0);
    await desk.close();
    await phone.close();
    await office.close();

    await stop();
    server = start();
    await ready();
    const fresh = await device();
    await fresh.goto(base);
    await fresh.locator("#username").fill("field");
    await fresh.locator("#password").fill(password);
    await fresh.locator("#login").click();
    await fresh.locator("#loginError").waitFor();
    await login(fresh, "field", replacement);
    const restored = await snapshot(fresh);
    assert.equal(restored.sessions.length, 1);
    assert.equal(restored.sessions[0].title, text);
    assert(restored.sessions[0].pinned && restored.sessions[0].settled);
    assert(
      (
        await (await post(fresh, "file", receipt, restored.workspaceId)).body()
      ).equals(photo),
    );
    assert.deepEqual(errors, []);
  },
);

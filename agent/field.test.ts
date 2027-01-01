import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";

test(
  "mobile field draft preserves the photo and original plan, exports a reply and enforces file scope",
  { timeout: 60_000 },
  async (t) => {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const addr = probe.address();
    assert(addr && typeof addr === "object");
    await probe[Symbol.asyncDispose]();
    const base = "http://127.0.0.1:" + addr.port;
    const dir = await mkdtemp(join(tmpdir(), "cdb-field-"));
    const operations = join(dir, "procedures");
    await mkdir(join(operations, "skills/humanizer"), { recursive: true });
    await writeFile(
      join(operations, "skills/humanizer/SKILL.md"),
      "Use short sentences in this draft.",
    );
    await mkdir(join(operations, "skills/company-help"));
    await writeFile(
      join(operations, "skills/company-help/SKILL.md"),
      "Explain the process.",
    );
    await mkdir(join(operations, "workflows"));
    await writeFile(
      join(operations, "workflows/catalog.json"),
      JSON.stringify({
        version: 1,
        workflows: [
          {
            id: "guide",
            title: "Guide",
            prompt: "Explain",
            inputs: ["Audience", "Deadline"],
            skills: ["company-help", "humanizer"],
          },
          {
            id: "draft",
            title: "Draft",
            prompt: "Draft a message",
            skill: "humanizer",
          },
        ],
      }),
    );
    const server = spawn(process.execPath, ["--import", "./temporary.ts", "server.ts", "--offline", "--temporary-parent=" + process.pid], {
      env: {
        ...process.env,
        BUILDTRACK_DATA: dir,
        BUILDTRACK_OPERATIONS: operations,
        PORT: String(addr.port),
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
      once(server, "exit").then(([code]) => {
        throw new Error("Server exited before startup: " + code);
      }),
    ]);
    const browser = await chromium.launch({
      executablePath:
        process.env.CHROMIUM_PATH ??
        (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 360, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // Chromium generates fixtures entirely in memory. No field records or credentials.
    await page.setContent(
      '<div style="border:8px solid brown;width:120px;height:220px">Opening</div>',
    );
    const photo = await page.screenshot({ type: "jpeg" });
    await page.setContent(
      '<div style="break-after:page">Cover</div><div>Sheet A2 — opening details</div>',
    );
    const plan = await page.pdf();
    await page.goto(base);
    const { workspaceId } = await (
      await page.request.get(base + "/api")
    ).json();
    const post = (path: string, data: unknown, workspace = workspaceId) =>
      page.request.post(base + "/api/" + path, {
        data,
        headers: { "x-workspace": workspace },
      });
    await page
      .locator("#skill option:checked")
      .filter({ hasText: "Auto" })
      .waitFor({ state: "attached" });
    const stale = await post("send", {
      id: "missing",
      text: "Stale session",
      files: [{ name: "opening.jpg", data: photo.toString("base64") }],
    });
    assert.equal(stale.status(), 400);
    const originals = join(dir, "demo", "files");
    assert.deepEqual(
      existsSync(originals) ? await readdir(originals) : [],
      [],
      "an invalid session cannot store uploads",
    );
    await page
      .locator("#ideas button")
      .filter({ hasText: /^Draft$/ })
      .tap();
    assert.match(
      await page.locator("#message").inputValue(),
      /Draft a message/,
    );
    assert.equal(await page.locator("#skill").inputValue(), "humanizer");
    const guide = page.locator("#ideas button").filter({ hasText: /^Guide$/ });
    await guide.tap();
    await page.getByLabel("Audience").fill("discard");
    await page
      .locator("#workflowInputs button")
      .filter({ hasText: "Cancel" })
      .tap();
    assert.equal(
      await page.locator("#message").inputValue(),
      "Draft a message",
    );
    assert.equal(await page.locator("#skill").inputValue(), "humanizer");
    await page.locator("#message").fill("");
    await page
      .locator("#ideas button")
      .filter({ hasText: /^Guide$/ })
      .tap();
    assert.equal(await page.getByLabel("Audience").inputValue(), "");
    await page.getByLabel("Audience").fill("  Project manager ");
    await page
      .locator("#workflowInputs button")
      .filter({ hasText: "Insert prompt" })
      .tap();
    assert.equal(
      await page.locator("#message").inputValue(),
      "Explain\n\nAudience: Project manager",
    );
    assert.equal(
      await page.locator("#skill").inputValue(),
      "company-help+humanizer",
    );
    assert.equal(
      await page.locator("#skill option:checked").textContent(),
      "Company help + Natural writing",
    );
    assert.equal(
      (
        await post("send", {
          id: null,
          text: "invalid",
          skill: "humanizer+company-help",
        })
      ).status(),
      400,
    );
    const fileInput = page.locator("#files");
    await fileInput.setInputFiles({
      name: "unsupported.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not a plan"),
    });
    await page.locator("#notice").waitFor();
    assert.equal(await page.locator("#attachments .attachment").count(), 0);
    await fileInput.setInputFiles([
      { name: "opening.jpg", mimeType: "image/jpeg", buffer: photo },
      { name: "plans.pdf", mimeType: "application/pdf", buffer: plan },
    ]);
    const sheet = page.locator('#attachments input[type="number"]');
    await sheet.fill("3");
    assert.equal(await page.locator("#attachments .attachment").count(), 2);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page
      .locator("#message")
      .fill("Compare the doorway with the plan and draft a question.");
    // A rejected page selection must preserve both files and the draft for correction.
    const failed = page.waitForResponse(base + "/api/send");
    await page.locator("#send").tap();
    assert.equal((await failed).status(), 400);
    await page.locator("#notice").waitFor();
    assert.equal(await page.locator("#attachments .attachment").count(), 2);
    assert.match(
      await page.locator("#message").inputValue(),
      /Compare the doorway/,
    );
    await sheet.fill("2");
    const sent = page.waitForResponse(base + "/api/send");
    await page.locator("#send").tap();
    const response = await sent;
    assert.equal(response.status(), 200, await response.text());
    assert.equal(response.request().postDataJSON().workflow, "guide");
    assert.equal(response.request().postDataJSON().skill, "company-help+humanizer");
    await page
      .locator("#messages article.assistant")
      .filter({ hasText: /offline/i })
      .waitFor();
    await page.locator('#send[aria-label="Send"]').waitFor();
    await page.reload();
    const original = page.locator("#messages .original");
    await original.filter({ hasText: /plans\.pdf.*p\. 2/ }).waitFor();
    async function download(button: ReturnType<typeof page.locator>) {
      const event = page.waitForEvent("download");
      await button.tap();
      const file = await event;
      return {
        name: file.suggestedFilename(),
        bytes: await readFile(await file.path()),
      };
    }
    for (const [name, bytes] of [
      ["opening.jpg", photo],
      ["plans.pdf", plan],
    ] as const) {
      const file = await download(original.filter({ hasText: name }));
      assert.equal(file.name, name);
      assert(file.bytes.equals(bytes), name + " must be byte-identical");
    }
    const exported = await download(page.locator("button.export"));
    assert.match(exported.name, /\.txt$/);
    assert.match(exported.bytes.toString(), /offline/i);
    assert.match(exported.bytes.toString(), /opening\.jpg/);
    assert.match(exported.bytes.toString(), /plans\.pdf.*page 2/i);
    assert.deepEqual(errors, []);

    const snapshot = await (await page.request.get(base + "/api")).json();
    assert.equal(snapshot.sessions.length, 1);
    const [session] = snapshot.sessions;
    assert.equal(session.messages[0].skill, "company-help+humanizer");
    assert.equal(session.messages.length, 2);
    const files = session.messages[0].files;
    assert.equal(files.length, 2);
    assert.equal(files[1].page, 2);
    assert(!JSON.stringify(snapshot).includes(photo.toString("base64")));
    assert(
      !JSON.stringify(snapshot).includes("Use short sentences in this draft."),
    );
    const file = files[0].id;
    assert.equal(
      (
        await post("file", { id: session.id, file }, "wrong-workspace")
      ).status(),
      409,
    );
    const other = await post("send", { id: null, text: "Separate site" });
    assert.equal(other.status(), 200);
    assert.equal(
      (await post("file", { id: (await other.json()).id, file })).status(),
      404,
    );
    for (const invalid of [
      { name: "bad.jpg", data: Buffer.from("broken").toString("base64") },
      { name: "../escape.jpg", data: photo.toString("base64") },
    ]) {
      const result = await post("send", {
        id: null,
        text: "Invalid field attachment",
        files: [invalid],
      });
      assert.equal(result.status(), 400, invalid.name);
    }
    assert.equal(
      (await (await page.request.get(base + "/api")).json()).sessions.length,
      2,
    );
  },
);

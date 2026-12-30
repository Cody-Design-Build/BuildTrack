import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runCommand, startTerminal } from "./terminal-runner.ts";

const available =
  spawnSync("/usr/bin/systemd-run", [
    "--user",
    "--scope",
    "--quiet",
    "/usr/bin/true",
  ]).status === 0;
const options = {
  skip: available ? false : "Needs a systemd user manager",
  timeout: 10000,
};

test(
  "scripts can persist files but cannot access a sibling workspace, host environment or network",
  options,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "runner-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = mkdtempSync(join(root, "member-"));
    writeFileSync(join(root, "private"), "other member");
    const out = await runCommand(
      dir,
      `set -e
test "$PWD" = /work
test ! -e '${root}/private'
test ! -e /run/cdb
test ! -e /home/employee/.pi
test -z "$BUILDTRACK_TEAM"
python3 -c 'import socket; assert socket.if_nameindex()==[(1,"lo")]; print("ready")' > status
node -e 'console.log(require("fs").readFileSync("status","utf8"))'`,
    );
    assert.match(out, /ready/);
    assert.equal(readFileSync(join(dir, "status"), "utf8"), "ready\n");
  },
);

test(
  "terminal has a TTY and retains shell state between writes",
  options,
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let text = "";
    const exit = await new Promise<number>((resolve) => {
      const terminal = startTerminal(
        dir,
        (data) => {
          text += data;
        },
        resolve,
      );
      t.after(() => terminal.stop());
      terminal.write("value=connected\r");
      terminal.write('test -t 0 && echo "result=$value" && stty size\rexit\r');
    });
    assert.equal(exit, 0, text);
    assert.match(text, /result=connected/);
    assert.match(text, /24 80/);
  },
);

test(
  "cancelling ends the whole process tree and leaves no delayed writes",
  options,
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const controller = new AbortController();
    const task = runCommand(
      dir,
      "(sleep .4; echo late > delayed) & echo started > started; wait",
      controller.signal,
    );
    for (
      let attempt = 0;
      attempt < 100 && !existsSync(join(dir, "started"));
      attempt++
    )
      await delay(20);
    controller.abort();
    await assert.rejects(task, { name: "AbortError" });
    assert.ok(existsSync(join(dir, "started")));
    await delay(500);
    assert.ok(!existsSync(join(dir, "delayed")));
  },
);
test(
  "runaway output is capped and failures expose a nonzero status",
  options,
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const out = await runCommand(dir, "yes");
    assert.match(out, /Output limit exceeded/);
    assert.ok(out.length < 66000);
    assert.match(await runCommand(dir, "exit 17"), /^Exit code 17/);
  },
);

import { terminals } from "./terminal.ts";
test(
  "terminal session is bound to one sign-in and shares only that member's files with approved jobs",
  options,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "team-shell-"));
    const service = terminals(root);
    t.after(() => {
      service.shutdown();
      rmSync(root, { recursive: true, force: true });
    });
    const shell = await service.request("a", "session", { action: "start" });
    assert.ok("id" in shell);
    const poll = { action: "poll", id: shell.id };
    await assert.rejects(service.request("b", "session", poll));
    await assert.rejects(service.request("a", "other", poll));
    await assert.rejects(service.request("a", "session", { action: "start" }));
    await service.request("a", "session", {
      action: "input",
      id: shell.id,
      input: "echo 42 > report; exit\r",
    });
    for (;;) {
      const response = await service.request("a", "session", poll);
      if ("exit" in response && response.exit !== undefined) {
        assert.equal(response.exit, 0);
        break;
      }
    }
    assert.match(await service.command("a", "cat report", "chat"), /\n42/);
    assert.deepEqual(
      await service.request("b", "other", { action: "list", path: "" }),
      { files: [] },
    );
    const second = await service.request("a", "session", { action: "start" });
    assert.ok("id" in second);
    service.revoke("session");
    await assert.rejects(
      service.request("a", "session", { action: "poll", id: second.id }),
    );
    const job = service.command("a", "sleep 10", "chat");
    service.cancel("a", "chat");
    await assert.rejects(job, { name: "AbortError" });
    const revoked = service.command("a", "sleep 10", "chat");
    service.sweep(
      () => false,
      () => false,
    );
    await assert.rejects(revoked, { name: "AbortError" });
  },
);

test(
  "a slow reader receives each acknowledged input chunk in full",
  options,
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const ready = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<number>();
    const shell = startTerminal(
      dir,
      (data) => {
        if (data.includes("LISTENING")) ready.resolve();
      },
      exited.resolve,
    );
    t.after(() => shell.stop());
    await shell.write(
      "stty -echo; echo LISTEN'ING'; sleep 0.25; cat > sample; exit\r",
    );
    await ready.promise;
    const chunk = ("a".repeat(1023) + "\n").repeat(32);
    for (let i = 0; i < 16; i++) await shell.write(chunk);
    await delay(100);
    await shell.write("\x04");
    assert.equal(await exited.promise, 0);
    assert.equal(readFileSync(join(dir, "sample")).length, chunk.length * 16);
  },
);

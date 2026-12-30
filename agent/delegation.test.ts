import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delegations } from "./delegation.ts";

test("delegated conversations persist, stay scoped and cannot approve or upgrade", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "bt-tasks-"));
  const open = () => delegations(root, "company", "https://app.example");
  let tasks = open();
  t.after(() => {
    tasks.close();
    rmSync(root, { recursive: true });
  });
  const session = {
    id: "one",
    running: false,
    messages: [
      { role: "user", text: "Find jobs" },
      { role: "assistant", text: "Done" },
    ],
  };
  const activity = async () => ({
    workspaceId: "workspace",
    sessions: [session],
  });
  const calls: object[] = [];
  let reviewing = false;
  const access = {
    user: "member",
    client: "client",
    activity,
    reviewing: () => reviewing,
    stopReview: () => {
      reviewing = false;
    },
    post: async (_: string, __: string, data: object) => {
      calls.push(data);
      return { id: "one" };
    },
  };

  const created = await tasks.run(access, {
    tool: "ask_agent",
    message: "Find jobs",
    permission: "automatic",
    label: "Shop",
  });
  assert.ok("body" in created);
  const taskId = created.body.taskId;
  assert.deepEqual(calls, [
    { id: null, text: "Find jobs", permission: "read-only" },
  ]);
  tasks.close();
  tasks = open();
  const query = { tool: "get_task_status", taskId };
  assert.equal(
    tasks.annotate("member", await activity()).sessions[0].external,
    "Shop",
  );
  for (const other of [{ user: "other" }, { client: "other" }])
    assert.equal((await tasks.run({ ...access, ...other }, query)).status, 404);
  const done = await tasks.run(access, query);
  assert.ok("body" in done && done.body.answer === "Done");
  assert.equal(
    (await tasks.run(access, { tool: "approve", taskId })).status,
    400,
  );
  session.running = reviewing = true;
  const pending = await tasks.run(access, query);
  assert.ok(
    "body" in pending &&
      pending.body.state === "awaiting_review" &&
      !pending.body.answer,
  );
  assert.equal(
    (await tasks.run(access, { tool: "cancel_task", taskId })).status,
    200,
  );
  assert.equal(reviewing, false);
  session.running = false;
  await tasks.run(access, {
    tool: "reply_to_task",
    message: "Continue",
    taskId,
    permission: "automatic",
  });
  assert.deepEqual(calls.at(-1), {
    id: "one",
    text: "Continue",
    permission: "read-only",
  });
  session.messages.push(
    { role: "user", text: "Continue" },
    { role: "user", text: "Private follow-up" },
  );
  assert.equal((await tasks.run(access, query)).status, 409);
  await tasks.run(access, {
    tool: "delegate_task",
    message: "Edit",
    permission: "automatic",
  });
  assert.deepEqual(calls.at(-1), { id: null, text: "Edit", permission: "ask" });
});

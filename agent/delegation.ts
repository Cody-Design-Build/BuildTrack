import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

type Session = {
  id: string;
  running: boolean;
  error?: string;
  messages: { role: string; text: string }[];
};
type Activity = { workspaceId: string; sessions: Session[] };
type Task = {
  session: string;
  permission: string;
  turns: number;
  workspace: string;
};
type Access = {
  user: string;
  client: string;
  activity: () => Promise<Activity>;
  post: (
    path: string,
    workspace: string,
    body: object,
  ) => Promise<{ id?: string }>;
  reviewing: (id: string) => boolean;
  stopReview: (id: string) => void;
};

export function delegations(root: string, company: string, app: string) {
  const db = new DatabaseSync(join(root, "delegations.sqlite"));
  db.exec(`CREATE TABLE IF NOT EXISTS tasks(
    id TEXT PRIMARY KEY, company TEXT, employee TEXT, client TEXT,
    workspace TEXT, session TEXT, permission TEXT, label TEXT, turns INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS task_owner ON tasks(company,employee,workspace)`);
  const read = db.prepare(
    "SELECT * FROM tasks WHERE id=? AND company=? AND employee=? AND client=?",
  );
  const add = db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,1)");
  const sources = db.prepare(
    "SELECT session,label FROM tasks WHERE company=? AND employee=? AND workspace=?",
  );
  const advance = db.prepare("UPDATE tasks SET turns=turns+1 WHERE id=?");
  const busy = new Set<string>();
  return {
    close: () => db.close(),
    annotate(user: string, activity: Activity) {
      const labels = new Map(
        sources
          .all(company, user, activity.workspaceId)
          .map((r) => [r.session, r.label]),
      );
      return {
        ...activity,
        sessions: activity.sessions.map((s) => ({
          ...s,
          external: labels.get(s.id),
        })),
      };
    },
    async run(access: Access, input: Record<string, unknown>) {
      const { tool, message, taskId, label } = input;
      const { user, client } = access;
      const start = tool === "ask_agent" || tool === "delegate_task";
      if (
        !start &&
        tool !== "reply_to_task" &&
        tool !== "cancel_task" &&
        tool !== "get_task_status"
      )
        return { status: 400 };
      if (
        (start || tool === "reply_to_task") &&
        (typeof message !== "string" ||
          !message.trim() ||
          message.length > 32000)
      )
        return { status: 400 };
      if (!start && typeof taskId !== "string") return { status: 400 };
      const key = start ? randomUUID() : String(taskId);
      const task = read.get(key, company, user, client) as Task | undefined;
      if (!start && !task) return { status: 404 };
      if (busy.has(key)) return { status: 409 };
      busy.add(key);
      try {
        const { workspaceId, sessions } = await access.activity();
        const session = sessions.find((s) => s.id === task?.session);
        if (task && (!session || task.workspace !== workspaceId))
          return { status: 404 };
        // A person continuing in the app takes over the conversation.
        if (
          session &&
          session.messages.filter((m) => m.role === "user").length !==
            task?.turns
        )
          return { status: 409 };
        const result = (id: string, state: string, answer?: string) => ({
          status: 200,
          body: {
            taskId: key,
            state,
            url: app + "/agent#" + encodeURIComponent(id),
            answer,
          },
        });
        if (session && tool === "get_task_status") {
          if (access.reviewing(session.id))
            return result(session.id, "awaiting_review");
          if (session.running) return result(session.id, "running");
          if (session.error)
            return result(
              session.id,
              session.error === "Stopped" ? "stopped" : "failed",
              session.error,
            );
          const last = session.messages.at(-1);
          return last?.role === "assistant"
            ? result(session.id, "completed", last.text)
            : result(session.id, "stopped");
        }
        if (session && tool === "cancel_task") {
          if (!session.running) return { status: 409 };
          access.stopReview(session.id);
          await access.post("/api/stop", workspaceId, { id: session.id });
          return result(session.id, "stopped");
        }
        if (session?.running) return { status: 409 };
        const permission =
          task?.permission ?? (tool === "ask_agent" ? "read-only" : "ask");
        const { id } = await access.post("/api/send", workspaceId, {
          id: session?.id ?? null,
          text: message,
          permission,
        });
        if (!id || (session && session.id !== id))
          throw Error("Invalid conversation");
        if (task) advance.run(key);
        else {
          const source =
            typeof label === "string" &&
            /^[\p{L}\p{N} ._@-]{1,64}$/u.test(label)
              ? label
              : client;
          add.run(
            key,
            company,
            user,
            client,
            workspaceId,
            id,
            permission,
            source,
          );
        }
        return result(id, "submitted");
      } finally {
        busy.delete(key);
      }
    },
  };
}

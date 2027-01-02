import { jobMail } from "./job-mail.ts";
import { personalMemory } from "./memory.ts";
import { terminals } from "./terminal.ts";
import { TerminalError } from "./terminal-files.ts";
import { DatabaseSync } from "node:sqlite";
import { skillAction, skillSettings } from "./skill-settings.ts";
import { delegations } from "./delegation.ts";
import { approvals } from "./actions.ts";
import { registerPage } from "./scoped-operations.ts";
import { scopedAction } from "./scoped-records.ts";
import { workspaceAction } from "./connections.ts";
import { httpsOrigin } from "./installation.ts";
import { stageArchive } from "./staging.ts";
import { definition } from "./personal.ts";
import { openDrafts } from "./drafts.ts";
import { createHash } from "node:crypto";
import { releases } from "./releases.ts";
import { probeDraft } from "./probe.ts";
import { teamFiles } from "./team-files.ts";
import { teamLock } from "./backup.ts";
import { createServer, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { openAccounts } from "./accounts.ts";
import { identities } from "./identity.ts";
import { employeeRecords } from "./employee-records.ts";
import { deviceLogins } from "./codex.ts";
import { workers } from "./workers.ts";

process.umask(0o077);
const root = resolve(
  process.env.BUILDTRACK_TEAM ||
    join(homedir(), ".local/share/buildtrack-agent/team"),
);
const port = Number(process.env.PORT ?? 4318);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("Invalid PORT");
const host = "127.0.0.1:" + port;
const offline = process.argv.includes("--offline");
const lock = teamLock(root);
const terminal =
  process.env.BUILDTRACK_TERMINAL === "1" && process.platform === "linux"
    ? terminals(root)
    : undefined;
const hosted = process.argv.includes("--supabase");
if (hosted && (offline || !process.env.BUILDTRACK_TEAM))
  throw Error("Hosted mode requires a dedicated team directory");
const cloud = hosted
  ? identities({
      url: process.env.BUILDTRACK_SUPABASE_URL ?? "",
      key: process.env.BUILDTRACK_SUPABASE_PUBLISHABLE_KEY ?? "",
      company: process.env.BUILDTRACK_COMPANY_ID ?? "",
    })
  : null;
const drafts = cloud
  ? openDrafts(root, process.env.BUILDTRACK_COMPANY_ID!)
  : null;
const library = cloud ? releases(process.env.BUILDTRACK_COMPANY_ID!) : null;
const preferences = library
  ? skillSettings(root, process.env.BUILDTRACK_COMPANY_ID!, library.snapshot)
  : null;
const managers = new Set<string>();
async function refreshManager(id: string, sid?: string) {
  const allowed = sid
    ? await cloud!.canManageCatalog(sid)
    : await cloud!.managerFor(id);
  if (allowed) managers.add(id);
  else managers.delete(id);
  return allowed;
}
const tested = new Map<string, string>();
let testing = false;
const invites = new Map<
  string,
  { code: string; until: number; copy?: { sender: string; workflow: unknown } }
>();
function pruneInvites() {
  for (const [id, item] of invites)
    if (item.until <= Date.now() || !cloud?.active(id)) invites.delete(id);
}
const accounts = cloud ? null : openAccounts(root);
const devices = deviceLogins(root);
const mailLinks = cloud ? jobMail(join(root, "job-mail.sqlite")) : undefined;
const memory = cloud
  ? personalMemory(root, process.env.BUILDTRACK_COMPANY_ID!)
  : null;
const reviews = cloud
  ? approvals(
      new DatabaseSync(join(root, "agent-permissions.sqlite")),
      process.env.BUILDTRACK_COMPANY_ID!,
    )
  : approvals();
const pool = cloud
  ? workers(
      root,
      false,
      cloud.active,
      (id) => employeeRecords(appOrigin, id, cloud.credential),
      async (id) => {
        await cloud.credential(id);
        if (managers.has(id)) await refreshManager(id);
        return cloud.active(id);
      },
      (id) => preferences!.view(id, managers.has(id)),
      async (id, input, permission, delegatedSession) => {
        if (
          input && typeof input === "object" &&
          "source" in input && input.source === "memory"
        ) {
          return memory!.action(id, input, permission, !!delegatedSession, reviews.ask, () => cloud.credential(id));
        }
        if (
          input &&
          typeof input === "object" &&
          "source" in input &&
          input.source === "skills"
        ) {
          if (delegatedSession) throw Error("Unavailable");
          await cloud.credential(id);
          const admin = await cloud.managerFor(id);
          return skillAction(
            preferences!,
            drafts!,
            id,
            admin,
            input,
            permission,
          );
        }
        if (!delegatedSession && input && typeof input === "object" &&
            "source" in input && input.source === "buildtrack" &&
            (await cloud.credential(id)).restricted) {
          return scopedAction(id, input, permission, reviews.ask,
            async (kind, args, reviewed) => {
              const result = await cloud.scopedRecords(id, kind, args, reviewed);
              if (kind !== "bank_register") return result;
              if (result.authorized !== true || process.env.BUILDTRACK_CONNECTIONS !== "1")
                throw Error("Banking unavailable");
              const { token, company } = await cloud.credential(id);
              return registerPage(appOrigin, token, company, args.cursor, async () =>
                (await cloud.scopedRecords(id, kind, args, reviewed)).authorized === true);
            });
        }
        return workspaceAction(
          appOrigin,
          id,
          async (employee) => {
            const session = await cloud.credential(employee, delegatedSession);
            if (session.restricted && input && typeof input === "object" && "source" in input &&
                ["terminal", "page", "buildtrack"].includes(String(input.source)))
              throw Error("This tool requires full workspace access");
            return session;
          },
          input,
          delegatedSession
            ? (user, chat, source, tool, args) =>
                reviews.askDelegated(user, chat, source, tool, args)
            : reviews.ask,
          process.env.BUILDTRACK_CONNECTIONS === "1",
          permission,
          !delegatedSession && terminal
            ? (command, conversation) =>
                terminal.command(id, command, conversation)
            : undefined,
          delegatedSession ? undefined : mailLinks,
        );
      },
      memory!.guidance,
    )
  : workers(root, offline, accounts!.active);
const standaloneCookie = cloud ? "__Host-cdbWorkspace" : "cdbTeam" + port;
const tick = cloud
  ? setInterval(() => {
      void cloud
        .sweep()
        .then(() =>
          terminal?.sweep((sid) => !!cloud.current(sid), cloud.active),
        );
      pruneInvites();
      devices.sweep(cloud.current);
    }, 15000)
  : undefined;
const current = (sid: string) =>
  cloud ? cloud.current(sid) : accounts!.verify(sid);
const logout = (sid: string) => {
  terminal?.revoke(sid);
  cloud ? cloud.logout(sid) : accounts!.logout(sid);
};
const appOrigin = hosted ? httpsOrigin(process.env.BUILDTRACK_APP_ORIGIN) : "";
const workspace = hosted
  ? httpsOrigin(process.env.BUILDTRACK_AGENT_ORIGIN)
  : "";
const tasks = cloud
  ? delegations(root, process.env.BUILDTRACK_COMPANY_ID!, appOrigin)
  : null;
const assets = new Map([
  ["/login", "login.html"],
  ["/login.js", "login.js"],
  ["/style.css", "style.css"],
  ["/inter.woff2", "inter.woff2"],
  ["/", "index.html"],
  ["/app.js", "app.js"],
  ["/context.js", "context.js"],
]);
if (cloud) {
  assets.set("/login", "access.html");
  assets.delete("/login.js");
  assets.set("/codex", "access.html");
  assets.set("/access.js", "access.js");
}
class Invalid extends Error {}
async function payload(req: IncomingMessage) {
  if (req.method === "GET") return Buffer.alloc(0);
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new Invalid();
  const path = req.url?.replace(/^\/native\//, "/");
  const limit =
    path === "/api/delegate"
      ? 200000
      : path === "/api/send" || path === "/api/terminal"
        ? 17 * 1024 * 1024
        : [
              "/api/memory",
              "/api/skills",
              "/api/admin/drafts",
              "/api/admin/drafts/stage",
              "/api/workflows",
              "/api/reviews",
              "/api/copies",
            ].includes(path ?? "")
          ? 400000
          : 8192;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Invalid();
    parts.push(part);
  }
  return Buffer.concat(parts);
}
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", "application/json");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
  const fail = (status: number, error: string) => {
    res.writeHead(status).end(JSON.stringify({ error }));
  };
  const native = !!cloud && req.url?.startsWith("/native/");
  const cookie = native ? "__Host-cdbNative" : standaloneCookie;
  const path = native ? req.url!.slice("/native".length) : (req.url ?? "");
  const draftMatch = path.match(
    /^\/api\/admin\/drafts\/([a-z0-9-]{1,64})\/([1-9][0-9]{0,9})$/,
  );
  const employee = req.headers["x-buildtrack-user"];
  const handoff = cloud && path === "/auth/handoff";
  if (cloud) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (
      req.headers.host !== new URL(workspace).host ||
      req.headers["x-forwarded-proto"] !== "https"
    )
      return fail(403, "Invalid host");
    if (tasks && req.url === "/api/delegate") {
      if (req.method !== "POST" || req.headers.origin || req.headers.cookie)
        return fail(403, "Bearer access only");
      const bearer = req.headers.authorization?.match(/^Bearer ([^ ]+)$/)?.[1];
      if (!bearer) return fail(401, "Sign in to BuildTrack");
      try {
        const input = JSON.parse((await payload(req)).toString());
        if (!input || typeof input !== "object")
          return fail(400, "Invalid task");
        const sid = await cloud.open(
          bearer,
          String(req.headers["x-buildtrack-company"] ?? ""),
          true,
        );
        const user = sid && cloud.current(sid);
        if (!sid || !user || !devices.connected(user.id))
          return fail(403, "Workspace unavailable");
        const valid = () =>
          !res.destroyed && cloud.current(sid)?.id === user.id;
        const forward = async (
          route: string,
          workspaceId = "",
          data?: object,
        ) => {
          const reply = await pool
            .get(user.id)
            .forward(
              route,
              data ? "POST" : "GET",
              workspaceId,
              Buffer.from(data ? JSON.stringify(data) : ""),
              valid,
              false,
              sid,
            );
          if (!valid() || reply.status !== 200)
            throw Error("Worker unavailable");
          return JSON.parse(reply.bytes.toString());
        };
        const result = await tasks.run(
          {
            user: user.id,
            client: user.client,
            activity: () => forward("/api/activity"),
            post: forward,
            reviewing: (id) =>
              reviews.list(user.id).some((r) => r.conversation === id),
            stopReview: (id) => reviews.cancel(user.id, id),
          },
          input,
        );
        if (!valid()) return fail(401, "Sign in to continue");
        res
          .writeHead(result.status)
          .end(JSON.stringify("body" in result ? result.body : {}));
      } catch (error) {
        if (error instanceof Invalid || error instanceof SyntaxError)
          return fail(400, "Invalid task");
        fail(503, "Workspace unavailable");
      }
      return;
    }
    if (native) {
      if (req.headers.origin !== appOrigin) return fail(403, "Invalid origin");
      const methods = draftMatch
        ? ["GET"]
        : new Map([
            ["/auth/me", ["GET"]],
            ["/api/workflows", ["POST"]],
            ["/api/invite", ["POST"]],
            ["/api/action", ["POST"]],
            ["/api/copies", ["GET", "POST"]],
            ["/api/reviews", ["GET", "POST"]],
            ["/api/memory", ["GET", "POST"]],
            ["/api/skills", ["GET", "POST"]],
            ["/api/admin/catalog", ["GET"]],
            ["/api/admin/reviews", ["POST"]],
            ["/api/admin/drafts", ["POST"]],
            ["/api/admin/drafts/stage", ["POST"]],
            ["/api/admin/drafts/test", ["POST"]],
            ["/api/admin/drafts/publish", ["POST"]],
            ["/api/admin/drafts/disable", ["POST"]],
            ["/api/admin/drafts/restore", ["POST"]],
            ["/auth/handoff", ["POST"]],
            ["/auth/logout", ["POST"]],
            ["/auth/codex", ["GET", "POST"]],
            ["/api", ["GET"]],
            ["/api/send", ["POST"]],
            ["/api/stop", ["POST"]],
            ["/api/context", ["GET"]],
            ["/api/file", ["POST"]],
            ["/api/brief", ["POST"]],
            ["/api/dropbox", ["POST"]],
            ["/api/terminal", ["POST"]],
            ["/api/update", ["POST"]],
          ]).get(path);
      if (!methods) return fail(404, "Not found");
      res.setHeader("Access-Control-Allow-Origin", appOrigin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "authorization,content-type,x-buildtrack-company,x-buildtrack-user,x-workspace",
      );
      res.setHeader("Access-Control-Allow-Methods", methods.join(", "));
      res.setHeader("Access-Control-Expose-Headers", "X-Employee");
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") return void res.writeHead(204).end();
      if (!methods.includes(req.method ?? ""))
        return fail(405, "Invalid method");
      if (!employee) return fail(403, "Missing employee");
    } else if (handoff) {
      if (req.headers.origin !== appOrigin) return fail(403, "Invalid origin");
      res.setHeader("Access-Control-Allow-Origin", appOrigin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "authorization,x-buildtrack-company",
      );
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        res.writeHead(204).end();
        return;
      }
      if (req.method !== "POST") return fail(405, "Invalid method");
    } else if (
      req.method !== "GET" &&
      (req.method !== "POST" || req.headers.origin !== workspace)
    )
      return fail(403, "Invalid origin");
  } else if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== "http://" + host) ||
    ["cross-site", "same-site"].includes(req.headers["sec-fetch-site"] ?? "")
  )
    return fail(403, "Invalid origin");
  const token =
    req.headers.cookie
      ?.split(/;\s*/)
      .find((v) => v.startsWith(cookie + "="))
      ?.slice(cookie.length + 1) ?? "";
  const set = (value: string) =>
    res.setHeader(
      "Set-Cookie",
      cookie +
        "=" +
        value +
        (cloud
          ? "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="
          : "; Path=/; HttpOnly; SameSite=Strict; Max-Age=") +
        (value ? (cloud ? 3600 : 43200) : 0),
    );
  try {
    const file = assets.get(path);
    if (handoff && cloud) {
      const bearer = req.headers.authorization?.match(/^Bearer ([^ ]+)$/)?.[1];
      if (!bearer) return fail(401, "Sign in to BuildTrack");
      const sid = await cloud.open(
        bearer,
        String(req.headers["x-buildtrack-company"] ?? ""),
      );
      if (!sid) return fail(403, "Workspace access is disabled");
      if (native && cloud.current(sid)?.id !== employee) {
        logout(sid);
        return fail(403, "Account changed");
      }
      // Opening an approval link must preserve the pending review.
      logout(token);
      set(sid);
      res.writeHead(204).end();
      return;
    }
    if (native) {
      const session = current(token);
      if (!session) return fail(401, "Sign in to continue");
      if (session.id !== employee) return fail(403, "Account changed");
    }
    if (req.method === "POST" && path === "/auth/logout") {
      await payload(req);
      const leaving = current(token);
      if (leaving) {
        reviews.cancel(leaving.id);
        terminal?.cancel(leaving.id);
      }
      logout(token);
      set("");
      res.end("{}");
      return;
    }
    const user = cloud
      ? await cloud.verify(
          token,
          (req.method === "GET" && path !== "/") || path === "/api/terminal",
        )
      : accounts!.verify(token);
    if (req.method === "GET" && file) {
      if (!user && (path === "/" || path === "/codex")) {
        res.writeHead(302, { location: "/login" }).end();
        return;
      }
      if (cloud && user && path === "/" && !devices.connected(user.id)) {
        res.writeHead(302, { location: "/codex" }).end();
        return;
      }
      res.setHeader(
        "Content-Type",
        file.endsWith(".woff2")
          ? "font/woff2"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".js")
              ? "text/javascript"
              : "text/html; charset=utf-8",
      );
      const bytes = readFileSync(new URL("./web/" + file, import.meta.url));
      res.end(
        cloud && /\.(html|js)$/.test(file)
          ? bytes
              .toString()
              .replaceAll("http://localhost:5173", appOrigin)
              .replaceAll("https://app.example.test", appOrigin)
              .replaceAll("https://ai.example.test", workspace)
          : bytes,
      );
      return;
    }
    if (accounts && req.method === "POST" && path === "/auth/login") {
      const values = JSON.parse((await payload(req)).toString());
      const next = await accounts.login(values?.username, values?.password);
      if (!next)
        return fail(401, "Check your sign-in details or try again later.");
      if (token) accounts.logout(token);
      set(next);
      res.end("{}");
      return;
    }
    if (!user) return fail(401, "Sign in to continue.");
    const username = "username" in user ? user.username : user.email;
    if (native) res.setHeader("X-Employee", username);
    if (native && cloud && memory && path === "/api/memory") {
      const data: unknown = req.method === "POST"
        ? JSON.parse((await payload(req)).toString())
        : undefined;
      const session = await cloud.verify(token);
      if (res.destroyed || session?.id !== user.id || session.delegated)
        return fail(403, "Access changed");
      if (req.method === "POST") {
        const status = memory.save(user.id, data);
        if (status !== 200) return fail(status, "Check your preferences and reload memory.");
      }
      res.end(JSON.stringify(memory.read(user.id)));
      return;
    }
    if (native && cloud && preferences && path === "/api/skills") {
      const data =
        req.method === "POST"
          ? JSON.parse((await payload(req)).toString())
          : undefined;
      const admin = await cloud.canManageCatalog(token);
      if ((await cloud.verify(token))?.id !== user.id)
        return fail(403, "Account changed");
      if (req.method === "POST") {
        if (!data || typeof data !== "object")
          return fail(400, "Invalid skill");
        const status = preferences.save(user.id, admin, data);
        if (status !== 200)
          return fail(status, "Check access and refresh skills");
      }
      res.end(JSON.stringify(preferences.list(user.id, admin)));
      return;
    }
    if (native && cloud && path === "/api/action") {
      const data = JSON.parse((await payload(req)).toString());
      if (
        !devices.connected(user.id) ||
        employee !== user.id ||
        (await cloud.verify(token))?.id !== user.id
      )
        return fail(409, "This review expired.");
      if (data.claimSurface === true) {
        const claim = reviews.claimSurface(user.id, data.id);
        if (!claim) return fail(409, "This surface review expired or was already claimed.");
        res.end(JSON.stringify({ claim }));
        return;
      }
      if (data.opened === true) {
        const expires = reviews.open(user.id, data.id);
        if (!expires) return fail(409, "This review expired.");
        res.end(JSON.stringify({ expires }));
        return;
      }
      if (data.forget === true) reviews.forget(user.id);
      else if (!reviews.answer(user.id, data.id, data.reply, data.scope, data.surfaceClaim))
        return fail(409, "This review expired.");
      res.end("{}");
      return;
    }
    if (
      cloud &&
      drafts &&
      library &&
      ["/api/reviews", "/api/copies", "/api/invite"].includes(path) &&
      devices.connected(user.id)
    ) {
      res.setHeader("X-Employee", username);
      if (req.method === "GET") {
        if (!(await cloud.verify(token))) return fail(403, "Access changed");
        if (path === "/api/copies") {
          pruneInvites();
          const copy = invites.get(user.id)?.copy;
          res.end(JSON.stringify(copy ? [copy] : []));
          return;
        }
        res.end(JSON.stringify(drafts.decisions(user.id)));
        return;
      }
      const request = JSON.parse((await payload(req)).toString());
      const data = path === "/api/copies" ? request?.workflow : request;
      if (employee !== user.id || (await cloud.verify(token))?.id !== user.id)
        return fail(403, "Account changed");
      if (path === "/api/invite") {
        const code = crypto.randomUUID();
        invites.set(user.id, { code, until: Date.now() + 900000 });
        res.end(JSON.stringify({ code }));
        return;
      }
      if (
        !data ||
        Object.keys(data).some(
          (k) =>
            !["title", "description", "prompt", "inputs", "skill"].includes(k),
        )
      )
        return fail(400, "Submit only the workflow fields");
      try {
        const { title, description, prompt, inputs, skill } = definition(data);
        const body = JSON.stringify({
          title,
          prompt,
          inputs,
          ...(description ? { description } : {}),
          ...(skill ? { skill } : {}),
        });
        if (
          (skill &&
            !preferences!
              .view(user.id, false)
              .skills.some(
                (s) => s.id === skill && !s.id.startsWith("personal:"),
              )) ||
          /https?:|@|bearer |password|secret|api[_ -]?key|sk-[a-z0-9]{12}|[a-f0-9]{8}-[a-f0-9-]{27}|\d{7}/i.test(
            body,
          )
        )
          return fail(
            400,
            "Remove private details and use a single available skill.",
          );
        if (path === "/api/copies") {
          pruneInvites();
          const entry = [...invites].find(
            ([id, i]) => id !== user.id && !i.copy && i.code === request.code,
          );
          if (!entry) return fail(409, "Invitation unavailable.");
          const [recipient, invitation] = entry;
          await cloud.credential(recipient);
          if (
            (await cloud.verify(token))?.id !== user.id ||
            !cloud.active(recipient) ||
            invitation.until <= Date.now() ||
            invitation.copy ||
            invites.get(recipient) !== invitation
          )
            return fail(409, "Invitation unavailable.");
          invitation.copy = { sender: username, workflow: JSON.parse(body) };
          res.end("{}");
          return;
        }
        const id = drafts.propose(user.id, body);
        if (!id) return fail(409, "Ten proposals already await review.");
        res.end(JSON.stringify({ id }));
        return;
      } catch {
        return fail(400, "Check the workflow fields.");
      }
    }
    if (path === "/api/admin/reviews" && req.method === "POST") {
      const data = JSON.parse((await payload(req)).toString());
      if (
        !cloud ||
        !drafts ||
        !library ||
        employee !== user.id ||
        !(await cloud.canManageCatalog(token))
      )
        return fail(403, "Admin required");
      const item = drafts.pending().find((r) => r.id === data?.id);
      if (!item) return fail(409, "Review unavailable");
      const { action, feedback = "", head } = data;
      if (
        typeof feedback !== "string" ||
        feedback.length > 500 ||
        !["approve", "decline"].includes(action)
      )
        return fail(400, "Invalid review");
      if (action === "approve") {
        try {
          library.commit(head, user.id, "approve", item.id, undefined, {
            ...item.workflow,
            id: "shared-" + item.id,
          });
        } catch {
          return fail(
            409,
            "Cannot publish. Check release and skill availability.",
          );
        }
      }
      drafts.decide(
        item.id,
        user.id,
        action === "approve" ? "approved" : "declined",
        feedback,
      );
      res.end("{}");
      return;
    }
    if (path === "/api/admin/drafts/stage" && req.method === "POST") {
      const data = JSON.parse((await payload(req)).toString());
      if (
        employee !== user.id ||
        !cloud ||
        !library ||
        !(await cloud.canManageCatalog(token))
      )
        return fail(403, "Admin required");
      try {
        const result = data.archive
          ? { markdown: await stageArchive(data.archive) }
          : library.upstream(data.id, data.revision);
        if (!(await cloud.canManageCatalog(token)))
          return fail(403, "Access changed");
        res.setHeader("X-Employee", username);
        res.end(JSON.stringify(result));
        return;
      } catch {
        return fail(400, "Unsupported import");
      }
    }
    const operation =
      req.method === "POST" &&
      path.match(/^\/api\/admin\/drafts\/(test|publish|restore|disable)$/)?.[1];
    const saving = path === "/api/admin/drafts" && req.method === "POST";
    if (
      saving ||
      operation ||
      (req.method === "GET" && (draftMatch || path === "/api/admin/catalog"))
    ) {
      const input =
        saving || operation
          ? JSON.parse((await payload(req)).toString())
          : undefined;
      if (!cloud || !(await cloud.canManageCatalog(token)))
        return fail(403, "Catalog administration requires an admin or owner.");
      if (!drafts) return fail(403, "Hosted administration required.");
      res.setHeader("X-Employee", username);
      if (operation && library) {
        if (employee !== user.id) return fail(403, "Account changed");
        const { id, revision, head } = input ?? {};
        if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id))
          return fail(400, "Invalid ID");
        const current = library.info().head;
        if (operation !== "test" && head !== current)
          return fail(409, "Library changed");
        if (operation === "disable" || operation === "restore") {
          try {
            library.commit(head, user.id, operation, id);
          } catch {
            return fail(409, "Release unavailable");
          }
        } else {
          const latest = () =>
            drafts.list(user.id).find((d) => d.id === id)?.revision;
          if (!Number.isSafeInteger(revision) || latest() !== revision)
            return fail(409, "Draft changed");
          const markdown = String(drafts.read(user.id, id, revision)!.markdown);
          const key = JSON.stringify([current, id, revision]);
          if (operation === "test") {
            if (testing) return fail(429, "Test in progress");
            if (!library.current()) return fail(409, "Source changed");
            let guidance;
            try {
              guidance = library.candidate(id, markdown).instructions.get(id);
            } catch {}
            if (!guidance)
              return fail(400, "Requires an approved skill and dependencies");
            testing = true;
            try {
              if (!(await probeDraft(id, guidance)))
                return fail(400, "Test failed");
              if (!(await cloud.canManageCatalog(token)))
                return fail(403, "Access changed");
              if (
                latest() !== revision ||
                current !== library.info().head ||
                !library.current()
              )
                return fail(409, "Draft or source changed");
              tested.set(user.id, key);
              const overlap = library
                .snapshot()
                .skills.filter(
                  (s) =>
                    s.id !== id &&
                    id
                      .split("-")
                      .some(
                        (part: string) =>
                          part.length > 2 && s.id.split("-").includes(part),
                      ),
                )
                .map((s) => s.title);
              res.end(
                JSON.stringify({ revision, head: current, guidance, overlap }),
              );
              return;
            } finally {
              testing = false;
            }
          }
          if (tested.get(user.id) !== key)
            return fail(409, "Retest this draft");
          try {
            library.commit(head, user.id, "publish", id, markdown);
          } catch {
            return fail(409, "Release unavailable");
          }
        }
        tested.clear();
        res.end(JSON.stringify(library.info()));
        return;
      }
      if (saving) {
        if (employee !== user.id)
          return fail(403, "Account changed. Reopen Settings.");
        const result = drafts.save(user.id, input);
        if (result === "invalid")
          return fail(400, "Check the skill ID and Markdown (64 KiB maximum).");
        if (result === "conflict")
          return fail(
            409,
            "A newer draft exists. Copy your changes before reopening it.",
          );
        res.end(JSON.stringify({ id: input.id, revision: input.revision + 1 }));
        return;
      }
      if (draftMatch) {
        const draft = drafts.read(
          user.id,
          draftMatch[1],
          Number(draftMatch[2]),
        );
        if (!draft) return fail(404, "Draft unavailable.");
        res.end(JSON.stringify(draft));
        return;
      }
      const {
        skills,
        workflows,
        excluded,
        instructions,
        references,
        order,
        bodies,
      } = library!.snapshot();
      const details = skills.map((skill) => ({
        ...skill,
        source: bodies.get(skill.id),
        instructions: instructions.get(skill.id),
        dependencies:
          order.get(skill.id)?.filter((id) => id !== skill.id) ?? [],
      }));
      const revision = createHash("sha256")
        .update(JSON.stringify([details, workflows, excluded, [...references]]))
        .digest("hex")
        .slice(0, 12);
      res.end(
        JSON.stringify({
          skills: details,
          workflows,
          excluded,
          revision,
          actor: user.id,
          release: library!.info(),
          reviews: drafts.pending(),
          drafts: drafts.list(user.id),
        }),
      );
      return;
    }
    if (cloud && path === "/auth/codex") {
      if (req.method === "POST") {
        await payload(req);
        devices.start(
          user.id,
          token,
          async () => (await cloud.verify(token))?.id === user.id,
        );
      }
      res.end(JSON.stringify({ ...devices.status(user.id, token), username }));
      return;
    }
    if (cloud && !devices.connected(user.id))
      return fail(403, "Connect Codex first");
    if (req.method === "GET" && path === "/auth/me") {
      res.end(
        JSON.stringify({
          username,
          actor: cloud ? user.id : undefined,
          terminal: native && !!terminal && !("restricted" in user && user.restricted),
          manageCatalog: cloud ? await cloud.canManageCatalog(token) : false,
        }),
      );
      return;
    }
    if (native && path === "/api/terminal") {
      if (!terminal || !("delegated" in user) || user.delegated || user.restricted)
        return fail(403, "Terminal unavailable.");
      const body: unknown = JSON.parse((await payload(req)).toString());
      const cached =
        !!body &&
        typeof body === "object" &&
        "action" in body &&
        (body.action === "poll" || body.action === "input");
      if (res.destroyed || (await cloud.verify(token, cached))?.id !== user.id)
        return fail(401, "Sign in to continue.");
      const result = await terminal.request(user.id, token, body);
      if (cloud.current(token)?.id !== user.id) {
        terminal.revoke(token);
        return fail(401, "Sign in to continue.");
      }
      res.end(JSON.stringify(result));
      return;
    }
    if (native && path === "/api/dropbox") {
      const mount = process.env.BUILDTRACK_TEAM_FILES;
      if (!mount || !mount.startsWith("/"))
        return fail(403, "Team files unavailable");
      const result = await teamFiles(
        mount,
        JSON.parse((await payload(req)).toString()),
      );
      if (res.destroyed || (await cloud.verify(token, false))?.id !== user.id)
        return fail(401, "Sign in to continue.");
      res.setHeader("X-Employee", username);
      if (Buffer.isBuffer(result)) {
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Disposition", "attachment");
        res.end(result);
      } else res.end(JSON.stringify(result));
      return;
    }
    const workerPath =
      native && path === "/api/context"
        ? "/api"
        : native && path === "/api"
          ? "/api/activity"
          : path;
    if (!(
      (req.method === "GET" &&
        (workerPath === "/api" || workerPath === "/api/activity")) ||
      (req.method === "POST" &&
        [
          "/api/workflows",
          "/api/send",
          "/api/stop",
          "/api/update",
          "/api/file",
          "/api/brief",
        ].includes(path))
    ))
      return fail(404, "Not found");
    const valid = () => !res.destroyed && current(token)?.id === user.id;
    let body = await payload(req);
    if (path === "/api/send") {
      const message = JSON.parse(body.toString());
      // Never forward a client-supplied grant. A disabled pilot must not block ordinary chat.
      if (message?.surfaceEnabled !== undefined) {
        message.surfaceEnabled = native && !!cloud &&
          await cloud.surfaceEnabled(token, message.surfaceEnabled).catch(() => false);
        body = Buffer.from(JSON.stringify(message));
      }
    }
    if (native && path === "/api/stop") {
      const chat = JSON.parse(body.toString()).id;
      reviews.cancel(user.id, chat);
      if (typeof chat === "string") terminal?.cancel(user.id, chat);
    }
    if (native && path === "/api/update") {
      const update = JSON.parse(body.toString());
      if (
        typeof update?.id !== "string" ||
        Object.keys(update).length < 2 ||
        Object.keys(update).some(
          (k) =>
            ![
              "id",
              "links",
              "title",
              "settled",
              "pinned",
              "unread",
              "instructions",
            ].includes(k),
        )
      )
        return fail(400, "Expected session settings");
    }
    if (!valid()) return fail(401, "Sign in to continue.");
    if (cloud && preferences?.restricted())
      await refreshManager(user.id, token);
    const result = await pool
      .get(user.id)
      .forward(
        workerPath,
        req.method,
        String(req.headers["x-workspace"] ?? ""),
        body,
        valid,
        !!cloud && req.headers["x-defer-directory"] === "1",
      );
    if (!valid()) return fail(401, "Sign in to continue.");
    res.setHeader("X-Employee", username);
    if (cloud) res.setHeader("X-Codex", "personal");
    res.setHeader("Content-Type", result.type);
    if (result.type === "application/octet-stream")
      res.setHeader("Content-Disposition", "attachment");
    if (native && path === "/api" && result.status === 200) {
      res.end(
        JSON.stringify({
          ...tasks!.annotate(user.id, JSON.parse(result.bytes.toString())),
          actions: reviews.list(user.id),
          rules: reviews.rules(user.id),
        }),
      );
      return;
    }
    res.writeHead(result.status).end(result.bytes);
  } catch (e) {
    if (e instanceof TerminalError)
      return fail(e.message === "Name already exists." ? 409 : 400, e.message);
    if (e instanceof Invalid || e instanceof SyntaxError)
      return fail(400, "Invalid request");
    if (token && !current(token)) return fail(401, "Sign in to continue.");
    fail(503, "Workspace unavailable. Try again.");
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(
    "BuildTrack Team — http://" + host + (offline ? " (offline)" : ""),
  ),
);
function shutdown() {
  terminal?.shutdown();
  server.close(async () => {
    await pool.close();
    clearInterval(tick);
    tasks?.close();
    memory?.close();
    drafts?.close();
    accounts?.close();
    lock.close();
  });
  server.closeAllConnections();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

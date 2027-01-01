import { pricing } from "./pricing.ts";
import { renderUpload } from "./files.ts";
import { connector } from "./buildtrack.ts";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCatalog } from "./catalog.ts";

const app = fileURLToPath(new URL(".", import.meta.url));
export function workerSandboxPath() {
  return process.env.BUILDTRACK_UBUNTU === "1"
    ? "/opt/buildtrack-agent/bin/bwrap"
    : "/usr/bin/bwrap";
}

function sandbox(home: string, run: string, offline: boolean) {
  const ubuntu = process.env.BUILDTRACK_UBUNTU === "1";
  const flags = [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--symlink",
    ubuntu ? "usr/lib64" : "usr/lib",
    "/lib64",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/bin",
    "/bin",
    "--ro-bind",
    process.execPath,
    "/node",
    "--bind",
    join(home, "data", offline ? "demo" : "private"),
    "/home/employee/data/" + (offline ? "demo" : "private"),
    "--bind",
    run,
    "/run/cdb",
    "--setenv",
    "HOME",
    "/home/employee",
    "--setenv",
    "PATH",
    "/usr/bin",
    "--setenv",
    "BUILDTRACK_DATA",
    "/home/employee/data",
    "--setenv",
    "BUILDTRACK_WORKER",
    "yes",
  ];
  if (ubuntu) flags.push("--ro-bind", "/usr/lib64", "/usr/lib64");
  for (const path of ["/usr/bin", "/usr/lib", "/usr/share", "/etc/fonts"])
    flags.push("--ro-bind", path, path);
  for (const name of [
    "server.ts",
    "runtime.ts",
    "crew-skill.ts",
    "session-context.ts",
    "files.ts",
    "catalog.ts",
    "personal.ts",
    "links.ts",
    "gate.ts",
    "workspace-edits.ts",
    "buildtrack.ts",
    "node_modules",
    "package.json",
  ])
    flags.push("--ro-bind", join(app, name), "/app/" + name);
  if (!offline) {
    flags.push(
      "--share-net",
      "--bind",
      join(home, ".pi"),
      "/home/employee/.pi",
    );
    for (const path of ["/etc/resolv.conf", "/etc/hosts", "/etc/ssl"])
      flags.push("--ro-bind", path, path);
  }
  return [
    ...flags,
    "--chdir",
    "/app",
    "/node",
    "server.ts",
    ...(offline ? ["--offline"] : []),
  ];
}
function launch(
  root: string,
  id: string,
  offline: boolean,
  records: ReturnType<typeof connector>,
  canReadSkills: () => Promise<boolean>,
  current: () => ReturnType<typeof loadCatalog>,
  connected?: (
    id: string,
    input: unknown,
    permission: import("./connections.ts").Permission,
    delegatedSession?: string,
  ) => Promise<string>,
  memory?: (id: string) => string,
) {
  const home = join(root, "employees", id);
  for (const dir of [
    home,
    join(home, "data"),
    join(home, "data", offline ? "demo" : "private"),
    ...(!offline ? [join(home, ".pi")] : []),
  ]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (realpathSync(dir) !== dir) throw Error("Invalid worker home");
  }
  const run = mkdtempSync("/tmp/cdb-worker-");
  let published = current();
  const { skills, workflows, instructions, references } = published;
  const price =
    process.env.BUILDTRACK_PRICE_HELPER === "1" &&
    process.env.BUILDTRACK_OPERATIONS &&
    instructions.has("estimating")
      ? pricing(process.env.BUILDTRACK_OPERATIONS)
      : undefined;
  writeFileSync(
    join(run, "catalog.json"),
    JSON.stringify({
      skills,
      pricing: !!price,
      required: published.required,
      externalRequired: published.externalRequired,
      connections: !!connected,
      terminal: !!connected && process.env.BUILDTRACK_TERMINAL === "1",
      workflows,
      instructions: [...instructions],
      references: [...references],
    }),
  );
  let generation = 0;
  const grants = new Map<
    string,
    { authorized: () => boolean; upload?: Buffer }
  >();
  // A turn outlives the send request. Keep its permission in the supervisor,
  // scoped to this employee and the random grant, never in model arguments.
  const turns = new Map<
    string,
    {
      permission: import("./connections.ts").Permission;
      delegatedSession?: string;
      surfaceEnabled: boolean;
    }
  >();
  const gate = createServer(async (req, res) => {
    // Durable tool calls outlive the HTTP grant. This socket belongs to one employee.
    if (
      price &&
      current().instructions.has("estimating") &&
      req.url?.startsWith("/price/")
    ) {
      try {
        if (req.url.length > 1024) throw Error();
        const args = JSON.parse(decodeURIComponent(req.url.slice(7)));
        res.end(JSON.stringify(await price(args, canReadSkills)));
      } catch {
        res.writeHead(403).end();
      }
      return;
    }
    if (connected && req.url === "/workspace-action" && req.method === "POST") {
      try {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 20000) throw Error();
        }
        const { turn, ...input } = JSON.parse(body);
        const grant = turns.get(turn);
        if (!grant || (grant.delegatedSession && input.source !== "buildtrack"))
          throw Error("Unavailable turn");
        if (input.source === "page" && input.tool?.startsWith("sidebar_") && !grant.surfaceEnabled)
          throw Error("Unavailable turn");
        res.end(
          await connected(id, input, grant.permission, grant.delegatedSession),
        );
      } catch {
        res.writeHead(403).end();
      }
      return;
    }
    if (req.url === "/skill-access") {
      const allowed =
        (await canReadSkills().catch(() => false)) &&
        req.headers["x-catalog"] === String(generation) &&
        published === current();
      res.writeHead(allowed ? 204 : 403).end();
      return;
    }
    const [, grant, path, record] = req.url!.split("/");
    const valid = () => grants.get(grant)?.authorized() === true;
    if (!valid()) {
      res.writeHead(403).end();
      return;
    }
    if (!path) {
      res.writeHead(204).end();
      return;
    }
    try {
      if (path === "memory") {
        const turn = turns.get(grant);
        if (!turn || turn.delegatedSession) throw Error();
        res.end(memory?.(id) ?? "");
        return;
      }
      if (path === "render") {
        const upload = grants.get(grant)?.upload;
        if (!upload || !/^[012]$/.test(record)) throw Error();
        const jpeg = await renderUpload(upload, Number(record));
        if (!valid()) throw Error();
        res.end(jpeg);
        return;
      }
      if (path === "job" && record) {
        const result = await records.job(decodeURIComponent(record));
        if (!valid()) throw Error();
        res.end(JSON.stringify(result));
        return;
      }
      if (path !== "directory") throw Error();
      const value = record
        ? await records.brief(decodeURIComponent(record))
        : await records.directory();
      if (!valid()) throw Error();
      res.end(JSON.stringify(value));
    } catch {
      res.writeHead(403).end();
    }
  });
  gate.listen(join(run, "gate"));
  const child = spawn(workerSandboxPath(), sandbox(home, run, offline), {
    env: {},
    stdio: ["ignore", "pipe", "inherit"],
  });
  const stopped = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let stop = false;
  function terminate() {
    stop = true;
    child.kill("SIGKILL");
    return stopped;
  }
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      terminate();
      reject(Error("Worker unavailable"));
    }, 15000);
    child.stdout.once("data", () => {
      clearTimeout(timer);
      resolve();
    });
    function cleanup() {
      clearTimeout(timer);
      stop = true;
      gate.close();
      rmSync(run, { force: true, recursive: true });
      reject(Error("Worker exited"));
    }
    child.once("exit", cleanup);
    child.once("error", cleanup);
  });
  return {
    terminate,
    dead: () => stop,
    async forward(
      path: string,
      method: string,
      workspace: string,
      body: Buffer,
      authorized: () => boolean,
      deferDirectory = false,
      delegatedSession?: string,
    ) {
      await ready;
      if (!authorized()) throw Error("Expired");
      const next = current();
      if (next !== published) {
        const { skills, workflows, instructions, references } = next;
        writeFileSync(
          join(run, "catalog-" + (generation + 1) + ".json"),
          JSON.stringify({
            skills,
            workflows,
            required: next.required,
            externalRequired: next.externalRequired,
            instructions: [...instructions],
            references: [...references],
          }),
          { flag: "wx" },
        );
        published = next;
        generation++;
      }
      const version = generation;
      const grant = crypto.randomUUID();
      if (path === "/api/send" && method === "POST" && connected) {
        const { permission: mode, surfaceEnabled } = JSON.parse(body.toString());
        turns.set(grant, {
          surfaceEnabled: !delegatedSession && surfaceEnabled === true,
          permission:
            mode === "automatic" || mode === "read-only" ? mode : "ask",
          delegatedSession,
        });
        setTimeout(() => turns.delete(grant), 30 * 60_000).unref();
      }
      let revoked = false;
      grants.set(grant, {
        authorized: () => {
          if (
            !revoked &&
            (!authorized() || published !== current() || version !== generation)
          )
            revoked = true;
          return !revoked;
        },
        upload: path === "/api/send" && method === "POST" ? body : undefined,
      });
      try {
        return await new Promise<{
          status: number;
          bytes: Buffer;
          type: string;
        }>((resolve, reject) => {
          const upstream = request(
            {
              socketPath: join(run, "worker"),
              agent: false,
              path:
                deferDirectory && method === "GET" && path === "/api"
                  ? "/api/activity"
                  : path,
              method,
              headers: {
                host: "127.0.0.1:4317",
                "x-grant": grant,
                "x-delegated": delegatedSession ? "1" : "0",
                "x-catalog": String(version),
                "x-workspace": workspace,
                "content-type": "application/json",
                "content-length": body.length,
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on("data", (chunk) => chunks.push(chunk));
              res.once("error", reject);
              res.once("end", () =>
                resolve({
                  status: res.statusCode ?? 500,
                  bytes: Buffer.concat(chunks),
                  type: res.headers["content-type"] ?? "application/json",
                }),
              );
            },
          );
          upstream.once("error", reject);
          // A send may verify the directory (45 s) then decode three files (12 s each).
          upstream.setTimeout(path === "/api/send" ? 90000 : 60000, () =>
            upstream.destroy(Error("Worker timed out")),
          );
          upstream.end(body);
        });
      } finally {
        grants.delete(grant);
      }
    },
  };
}
export function workers(
  root: string,
  offline: boolean,
  active: (id: string) => boolean,
  connectorFor: (id: string) => ReturnType<typeof connector> = (id) =>
    connector(id, offline),
  verifySkills: (id: string) => Promise<boolean> = async (id) => active(id),
  source?: (id: string) => ReturnType<typeof loadCatalog>,
  connected?: (
    id: string,
    input: unknown,
    permission: import("./connections.ts").Permission,
    delegatedSession?: string,
  ) => Promise<string>,
  memory?: (id: string) => string,
) {
  const pool = new Map<string, ReturnType<typeof launch>>();
  const timer = setInterval(() => {
    for (const [id, worker] of pool)
      if (worker.dead() || !active(id)) {
        worker.terminate();
        pool.delete(id);
      }
  }, 500);
  return {
    get(id: string) {
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
        throw Error("Invalid worker id");
      let worker = pool.get(id);
      if (!worker || worker.dead()) {
        const initial = source ? undefined : loadCatalog();
        worker = launch(
          root,
          id,
          offline,
          connectorFor(id),
          () => verifySkills(id),
          source ? () => source(id) : () => initial!,
          connected,
          memory,
        );
        pool.set(id, worker);
      }
      return worker;
    },
    async close() {
      clearInterval(timer);
      await Promise.all([...pool.values()].map((w) => w.terminate()));
    },
  };
}

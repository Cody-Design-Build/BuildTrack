import { workspaceEdits } from "./workspace-edits.ts";
import { request as send, type IncomingMessage } from "node:http";

// Workers can ask only their own supervisor, while the browser request is active.
export function fromGateway(req: IncomingMessage, path: string) {
  const grant = req.headers["x-grant"];
  if (typeof grant !== "string" || !/^[a-f0-9-]{36}$/.test(grant))
    throw Error("Expired grant");
  return readGate("/" + grant + "/" + path, 50000);
}

export async function priceLine(args: unknown) {
  const path = "/price/" + encodeURIComponent(JSON.stringify(args));
  if (path.length > 1024) throw Error("Invalid pricing input");
  return (await readGate(path, 20000)).toString();
}

export async function requestWorkspaceAction(args: unknown) {
  // Leave time for first display, review, fresh record checks and dispatch.
  const longReview = args && typeof args === "object" && "source" in args &&
    (args.source === "buildtrack" || (args.source === "provider" &&
      "tool" in args && typeof args.tool === "string" && workspaceEdits.has(args.tool)));
  const timeout = longReview ? 25 * 60_000 : 360_000;
  return (
    await readGate("/workspace-action", timeout, JSON.stringify(args))
  ).toString();
}

function readGate(path: string, timeout: number, body?: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const request = send(
      {
        socketPath: "/run/cdb/gate",
        agent: false,
        method: body ? "POST" : "GET",
        path,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          res.statusCode === 200
            ? resolve(Buffer.concat(chunks))
            : reject(Error("Unavailable")),
        );
      },
    );
    request.setTimeout(timeout, () => request.destroy(Error("Timeout")));
    request.on("error", reject);
    request.end(body);
  });
}

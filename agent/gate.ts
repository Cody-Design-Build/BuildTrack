import { get, type IncomingMessage } from "node:http";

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

function readGate(path: string, timeout: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const request = get(
      {
        socketPath: "/run/cdb/gate",
        agent: false,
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
  });
}

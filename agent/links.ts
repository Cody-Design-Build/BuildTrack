import { fromGateway } from "./gate.ts";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { connector } from "./buildtrack.ts";

type Directory = Awaited<ReturnType<ReturnType<typeof connector>["directory"]>>;
const unavailable: Directory = { status: "unavailable", records: [] };
export class LinkError extends Error {}

export function recordLinks(
  db: DatabaseSync,
  worker: boolean,
  offline: boolean,
) {
  const local = worker ? undefined : connector("personal", offline);
  db.exec(
    "CREATE TABLE IF NOT EXISTS record_links(session TEXT PRIMARY KEY, refs TEXT NOT NULL) STRICT",
  );
  const save = db.prepare("INSERT OR REPLACE INTO record_links VALUES (?,?)");
  const read = db.prepare("SELECT refs FROM record_links WHERE session=?");
  async function directory(req: IncomingMessage): Promise<Directory> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      const result = local
        ? local.directory()
        : fromGateway(req, "directory").then(
            (text) => JSON.parse(text.toString()) as Directory,
          );
      return await Promise.race([
        result,
        new Promise<Directory>((resolve) => {
          timeout = setTimeout(() => resolve(unavailable), 45000);
        }),
      ]);
    } catch {
      return unavailable;
    } finally {
      clearTimeout(timeout);
    }
  }
  return {
    directory,
    saved(session: string): string[] {
      const raw = read.get(session)?.refs;
      return typeof raw === "string" ? JSON.parse(raw) : [];
    },
    async job(req: IncomingMessage, id: string) {
      return local
        ? local.job(id)
        : JSON.parse(
            (
              await fromGateway(req, "job/" + encodeURIComponent(id))
            ).toString(),
          );
    },
    visible(session: string, allowed: Set<string>): string[] {
      const value = read.get(session)?.refs;
      if (typeof value !== "string") return [];
      const ids: string[] = JSON.parse(value);
      return ids.filter((id) => allowed.has(id));
    },
    async validate(req: IncomingMessage, input: unknown) {
      if (input === undefined) return;
      if (
        !Array.isArray(input) ||
        input.length > 20 ||
        input.some((id) => typeof id !== "string" || !id || id.length > 256) ||
        new Set(input).size !== input.length
      )
        throw new LinkError("Choose up to 20 distinct records.");
      if (input.length) {
        const allowed = new Set(
          (await directory(req)).records.map((r) => r.id),
        );
        if (input.some((id) => !allowed.has(id)))
          throw new LinkError(
            "A record is unavailable. Refresh the list and try again.",
          );
      }
      return JSON.stringify(input);
    },
    store(id: string, refs?: string) {
      if (refs !== undefined) save.run(id, refs);
    },
    async brief(req: IncomingMessage, id: string) {
      try {
        return local
          ? await local.brief(id)
          : JSON.parse(
              (
                await fromGateway(req, "directory/" + encodeURIComponent(id))
              ).toString(),
            );
      } catch {
        throw new LinkError(
          "Could not verify this job. Refresh and try again.",
        );
      }
    },
  };
}

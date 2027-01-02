import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  skillPath,
  combined,
  source,
  loadCatalog,
  type Workflow,
} from "./catalog.ts";

type Changes = Map<string, string | null>;
export function releases(
  company: string,
  root = process.env.BUILDTRACK_OPERATIONS,
  enabled = process.env.BUILDTRACK_GIT_RELEASES === "1",
  expectedRemote = process.env.BUILDTRACK_OPERATIONS_REMOTE,
) {
  const hostedCatalog = (changes?: Changes, additions?: Workflow[]) =>
    loadCatalog(root, changes, additions, true);
  const ref = "refs/heads/workspace-" + company;
  function git(args: string[], input?: string, index?: string) {
    return execFileSync(
      "git",
      ["-C", root!, "-c", "core.hooksPath=/dev/null", ...args],
      {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        timeout: 3000,
        stdio: ["pipe", "pipe", "pipe"],
        input,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_INDEX_FILE: index,
          GIT_AUTHOR_NAME: "BuildTrack Workspace",
          GIT_AUTHOR_EMAIL: "workspace@localhost",
          GIT_COMMITTER_NAME: "BuildTrack Workspace",
          GIT_COMMITTER_EMAIL: "workspace@localhost",
        },
      },
    ).trim();
  }
  if (
    enabled &&
    (!root ||
      !/^[a-f0-9-]{36}$/.test(company) ||
      !expectedRemote ||
      git(["remote", "get-url", "origin"]) !== expectedRemote)
  )
    throw Error("Expected dedicated company checkout");
  if (
    enabled &&
    git(["status", "--porcelain", "--", "skills", "workflows", "_shared"])
  )
    throw Error("Expected clean company source");
  const base = enabled ? git(["rev-parse", "HEAD"]) : "";
  const digest = (c = hostedCatalog()) => {
    return createHash("sha256")
      .update(
        JSON.stringify([
          c.skills,
          c.workflows,
          c.excluded,
          ...c.instructions,
          ...c.references,
          ...c.order,
          ...c.bodies,
        ]),
      )
      .digest("hex");
  };
  const fingerprint = digest();
  function read(head: string): { changes: Changes; additions: Workflow[] } {
    if (head === base) return { changes: new Map(), additions: [] };
    const data = JSON.parse(
      git(["show", head + ":workflows/workspace-release.json"]),
    );
    if (data.base !== base) throw Error("Source changed");
    // A saved company revision may predate the built-in design workflows. Check
    // every other input against the exact former catalog before carrying it forward.
    if (data.fingerprint !== fingerprint) {
      const priorChanges: Changes = new Map(data.changes);
      // Typed collections revised an existing designer without introducing a reserved ID.
      if (data.fingerprint === digest(loadCatalog(root, new Map(), [], "before-typed-collections")))
        return { changes: priorChanges, additions: data.additions ?? [] };
      // A previously custom skill must never silently become a discoverable workflow.
      const previous = [
        ["before-action-design", "design-actions"],
        ["before-data-design", "design-data"],
        ["before-view-design", "design-views"],
      ] as const;
      for (const [version, id] of previous) {
        if (priorChanges.has(id)) throw Error("Source changed");
        if (data.fingerprint === digest(loadCatalog(root, new Map(), [], version)))
          return { changes: priorChanges, additions: data.additions ?? [] };
      }
      throw Error("Source changed");
    }
    return { changes: new Map(data.changes), additions: data.additions ?? [] };
  }
  let head = enabled
    ? git(["for-each-ref", "--format=%(objectname)", ref]) || base
    : base;
  let { changes, additions } = read(head);
  let catalog = hostedCatalog(changes, additions);
  function history() {
    if (!enabled) return [];
    return [
      ...(head === base
        ? []
        : git([
            "log",
            "--first-parent",
            "-30",
            "--format=%H %ct %s",
            base + ".." + head,
          ])
            .split("\n")
            .map((line) => {
              const [revision, time, ...summary] = line.split(" ");
              return {
                revision,
                time: Number(time) * 1000,
                summary: summary.join(" "),
              };
            })),
      { revision: base, time: 0, summary: "Original company library" },
    ];
  }
  function candidate(id: string, value: string | null) {
    return hostedCatalog(new Map(changes).set(id, value), additions);
  }
  return {
    upstream(id: string, revision: string) {
      if (
        !enabled ||
        !catalog.order.has(id) ||
        typeof revision !== "string" ||
        !/^[a-f0-9]{40}$/.test(revision)
      )
        throw Error("Unapproved import");
      git([
        "merge-base",
        "--is-ancestor",
        revision,
        "refs/remotes/origin/main",
      ]);
      const path = skillPath(id);
      if (!git(["ls-tree", revision, "--", path]).startsWith("100644 blob "))
        throw Error("Not a document");
      const markdown = git(["show", revision + ":" + path]);
      if (
        !markdown ||
        Buffer.byteLength(markdown) > 65536 ||
        markdown.includes("\0") ||
        markdown.includes("�")
      )
        throw Error("Invalid Markdown");
      return {
        markdown,
        diff: git([
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          head,
          revision,
          "--",
          path,
        ]),
      };
    },
    snapshot: () => catalog,
    info: () => ({ enabled, head, history: history() }),
    candidate,
    current: () => fingerprint === digest(),
    commit(
      expected: string,
      actor: string,
      action: "publish" | "disable" | "restore" | "approve",
      id: string,
      value?: string,
      workflow?: Workflow,
    ) {
      if (
        !enabled ||
        expected !== head ||
        fingerprint !== digest() ||
        git(["rev-parse", "HEAD"]) !== base
      )
        throw Error("Stale release");
      let next: Changes;
      let entries = additions;
      if (action === "restore") {
        if (!history().some((h) => h.revision === id))
          throw Error("Unknown release");
        const previous = read(id);
        next = previous.changes;
        entries = previous.additions;
      } else if (action === "approve" && workflow) {
        next = changes;
        entries = [...entries, workflow];
      } else {
        if (action === "disable" && !catalog.order.has(id))
          throw Error("Unavailable skill");
        if (action === "publish" && !value?.trim())
          throw Error("Missing source");
        next = new Map(changes).set(id, action === "disable" ? null : value!);
      }
      const result = hostedCatalog(next, entries);
      if (action === "publish" && !result.instructions.has(id))
        throw Error("Unavailable dependencies");
      if (workflow && !result.workflows.some((w) => w.id === workflow.id))
        throw Error("Invalid workflow");
      const dir = mkdtempSync(join(tmpdir(), "cdb-release-"));
      try {
        const index = join(dir, "index");
        git(["read-tree", base], undefined, index);
        function stage(path: string, text: string) {
          const hash = git(["hash-object", "-w", "--stdin"], text);
          git(
            ["update-index", "--add", "--cacheinfo", "100644", hash, path],
            undefined,
            index,
          );
        }
        for (const [skill, text] of next)
          if (text !== null) stage(skillPath(skill), text);
        if (entries.length)
          stage(
            "workflows/catalog.json",
            combined(source(root!, "workflows/catalog.json"), entries),
          );
        stage(
          "workflows/workspace-release.json",
          JSON.stringify({
            base,
            fingerprint,
            changes: [...next],
            additions: entries,
          }),
        );
        const tree = git(["write-tree"], undefined, index);
        const revision = git([
          "commit-tree",
          tree,
          "-p",
          head,
          "-m",
          action + " " + id + " by " + actor,
        ]);
        git([
          "update-ref",
          ref,
          revision,
          head === base ? "0".repeat(base.length) : head,
        ]);
        head = revision;
        changes = next;
        additions = entries;
        catalog = result;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { loadCatalog } from "./catalog.ts";

type Catalog = ReturnType<typeof loadCatalog>;
type Personal = {
  id: string;
  markdown: string;
  enabled: boolean;
  workflow?: boolean;
  proposal?: string;
  revision: number;
};
type Rule = { audience: string; tester: string; revision: number };
const valid = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) &&
  id.length <= 48;
const document = (text: unknown): text is string =>
  typeof text === "string" &&
  !!text.trim() &&
  !text.includes("\0") &&
  Buffer.byteLength(text) <= 12000;

export function skillSettings(
  root: string,
  company: string,
  source: () => Catalog,
) {
  const db = new DatabaseSync(join(root, "skill-settings.sqlite"));
  db.exec(
    "CREATE TABLE IF NOT EXISTS preferences(company TEXT, owner TEXT, id TEXT, value TEXT, PRIMARY KEY(company,owner,id)) STRICT",
  );
  const rows = db.prepare(
    "SELECT id,value FROM preferences WHERE company=? AND owner=? ORDER BY id",
  );
  const write = db.prepare(
    "INSERT OR REPLACE INTO preferences VALUES(?,?,?,?)",
  );
  function read<T>(owner: string) {
    return new Map(
      rows
        .all(company, owner)
        .map((row) => [String(row.id), JSON.parse(String(row.value)) as T]),
    );
  }
  const rules = read<Rule>("");
  const cache = new Map<
    string,
    { base: Catalog; admin: boolean; result: Catalog }
  >();
  function rule(id: string): Rule {
    return (
      rules.get(id) ?? {
        audience: source().skills.some(s => s.id === id && s.workflow) || ["humanizer", "company-help", "estimating"].includes(id)
          ? "optional"
          : "off",
        tester: "",
        revision: 0,
      }
    );
  }
  function visible(id: string, user: string, admin: boolean) {
    const { audience, tester } = rule(id);
    return (
      audience === "everyone" ||
      audience === "optional" ||
      (admin &&
        (audience === "admins" || (audience === "tester" && user === tester)))
    );
  }
  function view(user: string, admin: boolean) {
    const base = source(),
      hit = cache.get(user);
    if (hit?.base === base && hit.admin === admin) return hit.result;
    const permitted = (id: string) =>
      base.order.get(id)?.every((dep) => visible(dep, user, admin));
    const skills = base.skills.filter((s) => permitted(s.id));
    const workflows = base.workflows.filter(
      (w) => !w.skill || (w.skills ?? [w.skill]).every(permitted),
    );
    const instructions = new Map<string, string>();
    for (const { id } of skills)
      instructions.set(id, base.instructions.get(id)!);
    for (const w of workflows)
      if (w.skill) instructions.set(w.skill, base.instructions.get(w.skill)!);
    const references = new Map(
      [...base.references].filter(([key]) => permitted(key.split("/")[0])),
    );
    const required = skills
      .filter((s) => !s.workflow && rule(s.id).audience !== "optional")
      .map((s) => s.id);
    for (const item of read<Personal>(user).values()) {
      if (!item.enabled) continue;
      const id = "personal:" + item.id;
      skills.push({
        id,
        title: "Personal · " + item.id,
        description: "Private procedure for this member",
        ...(item.workflow ? { workflow: true } : {}),
        references: [],
      });
      instructions.set(id, item.markdown);
    }
    const externalRequired = required.filter((id) =>
      base.order.get(id)?.every((dep) => visible(dep, user, false)),
    );
    const result = {
      ...base,
      skills,
      workflows,
      instructions,
      references,
      required,
      externalRequired,
      bodies: new Map<string, string>(),
      order: new Map<string, string[]>(),
      excluded: [],
    };
    cache.set(user, { base, admin, result });
    return result;
  }
  function list(user: string, admin: boolean) {
    const base = source(),
      available = view(user, admin);
    return {
      admin,
      personal: [...read<Personal>(user).values()],
      company: base.skills.flatMap((s) => {
        const active = available.instructions.has(s.id);
        if (!admin && !active) return [];
        const { audience, revision, tester } = rule(s.id);
        return [
          {
            ...s,
            active,
            audience,
            revision,
            mine: tester === user,
            markdown: base.bodies.get(s.id),
          },
        ];
      }),
    };
  }
  function save(
    user: string,
    admin: boolean,
    data: Record<string, unknown>,
    proposal = false,
  ) {
    const { id, revision, audience, markdown, enabled } = data;
    if (data.kind === "company") {
      if (!admin || proposal) return 403;
      if (
        typeof id !== "string" ||
        !source().skills.some((s) => s.id === id) ||
        typeof audience !== "string" ||
        !["everyone", "admins", "tester", "off"].includes(audience)
      )
        return 400;
      if (typeof revision !== "number" || rule(id).revision !== revision)
        return 409;
      const next = {
        audience,
        tester: audience === "tester" ? user : "",
        revision: revision + 1,
      };
      write.run(company, "", id, JSON.stringify(next));
      rules.set(id, next);
      cache.clear();
    } else {
      if (data.kind !== "personal" || !valid(id)) return 400;
      const personal = read<Personal>(user),
        old = personal.get(id);
      if ((old?.revision ?? 0) !== revision) return 409;
      if (data.remove === true && !proposal && old) {
        db.prepare(
          "DELETE FROM preferences WHERE company=? AND owner=? AND id=?",
        ).run(company, user, id);
      } else {
        if (
          !document(markdown) ||
          (!old && personal.size >= 32) ||
          (!proposal && typeof enabled !== "boolean") ||
          (data.workflow !== undefined && typeof data.workflow !== "boolean")
        )
          return 400;
        const workflow = proposal || data.workflow === undefined ? old?.workflow : data.workflow;
        const next = proposal
          ? {
              id,
              markdown: old?.markdown ?? "",
              enabled: old?.enabled ?? false,
              proposal: markdown,
            }
          : {
              id,
              markdown,
              enabled,
              proposal: data.keepProposal ? old?.proposal : undefined,
            };
        write.run(
          company,
          user,
          id,
          JSON.stringify({ ...next, workflow, revision: Number(revision) + 1 }),
        );
      }
      cache.delete(user);
    }
    return 200;
  }
  return {
    view,
    list,
    save,
    restricted: () =>
      [...rules.values()].some(
        (r) => r.audience === "admins" || r.audience === "tester",
      ),
    close: () => db.close(),
  };
}

export function skillAction(
  preferences: ReturnType<typeof skillSettings>,
  drafts: ReturnType<typeof import("./drafts.ts").openDrafts>,
  id: string,
  admin: boolean,
  input: object,
  permission: string,
) {
  const { tool, params } = input as Record<string, unknown>;
  if (tool === "list") {
    const { company, personal } = preferences.list(id, admin);
    return JSON.stringify({
      company: company.map(({ id, title }) => ({ id, title })),
      personal: personal.map(({ id, revision, enabled }) => ({
        id,
        revision,
        enabled,
      })),
      companyDrafts: admin ? drafts.list(id) : [],
    });
  }
  if (tool === "read" && typeof params === "string") {
    const { kind, id: key } = JSON.parse(params);
    const { company, personal } = preferences.list(id, admin);
    if (kind === "personal")
      return JSON.stringify(
        personal.find((s) => s.id === key) ?? { unavailable: true },
      );
    if (!admin || kind !== "company") throw Error("Unavailable");
    const latest = drafts.list(id).find((d) => d.id === key);
    const data = latest
      ? drafts.read(id, key, Number(latest.revision))
      : company.find((s) => s.id === key);
    return JSON.stringify(
      data
        ? { markdown: data.markdown, revision: latest?.revision ?? 0 }
        : { unavailable: true },
    );
  }
  if (
    tool !== "propose" ||
    permission === "read-only" ||
    typeof params !== "string"
  )
    throw Error("Unavailable");
  const data = JSON.parse(params);
  const { kind, id: key, markdown, revision } = data;
  const saved =
    kind === "company"
      ? admin && drafts.save(id, { id: key, markdown, revision }) === "saved"
      : preferences.save(id, admin, data, true) === 200;
  return JSON.stringify({
    saved,
    active: false,
    review: "Settings → Skills",
  });
}

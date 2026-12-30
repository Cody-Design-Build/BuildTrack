import { randomUUID } from "node:crypto";

import type { DatabaseSync } from "node:sqlite";

// These provider operations also have to pass the connector's read-only route.
export const providerReads = new Set([
  "gmail_search",
  "gmail_read",
  "truss_getCompany",
  "truss_getContact",
]);

export type Change = { label: string; before: string; after: string };
export type Proposal = {
  changes?: Change[];
  id: string;
  conversation: string;
  source: string;
  tool: string;
  args: Record<string, unknown>;
  expires: number;
  rememberable: boolean;
  automatic: boolean;
  preapproved: boolean;
};

export const reviewExpired = Symbol("review expired");

export function approvals(db?: DatabaseSync, company = "") {
  db?.exec(`CREATE TABLE IF NOT EXISTS permissions (
    company TEXT, owner TEXT, conversation TEXT, source TEXT, tool TEXT, binding TEXT,
    PRIMARY KEY(company,owner,conversation,source,tool,binding)) STRICT`);
  const rules = (user: string) =>
    db
      ?.prepare(
        "SELECT DISTINCT conversation,source,tool FROM permissions WHERE company=? AND owner=?",
      )
      .all(company, user) ?? [];
  const pending = new Map<
    string,
    {
      user: string;
      binding: string;
      proposal: Proposal;
      finish: (reply: unknown) => void;
    }
  >();
  return {
    rules,
    forget(user: string) {
      for (const entry of pending.values()) {
        if (entry.user === user && entry.proposal.preapproved)
          entry.finish(false);
      }
      db?.prepare("DELETE FROM permissions WHERE company=? AND owner=?").run(
        company,
        user,
      );
    },
    list(user: string) {
      return [...pending.values()]
        .filter((entry) => entry.user === user)
        .map((entry) => entry.proposal);
    },
    ask(
      user: string,
      conversation: string,
      source: string,
      tool: string,
      args: Record<string, unknown>,
      automatic = false,
      binding = "",
      changes?: Change[],
    ) {
      if (
        !conversation ||
        [...pending.values()].some(
          (entry) =>
            entry.user === user && entry.proposal.conversation === conversation,
        )
      )
        throw Error("Review pending");
      const rememberable =
        !!db &&
        !!company &&
        automatic &&
        ((source === "page" && tool === "controls") ||
          (source === "provider" &&
            providerReads.has(tool) &&
            /^[a-f0-9]{32}$/.test(binding)));
      const preapproved =
        rememberable &&
        !!db
          ?.prepare(
            "SELECT 1 FROM permissions WHERE company=? AND owner=? AND conversation IN (?, '') AND source=? AND tool=? AND binding=?",
          )
          .get(company, user, conversation, source, tool, binding);
      // Page labels still have to come from the active browser.
      if (preapproved && source === "provider") return Promise.resolve(true);
      const id = randomUUID();
      const proposal = {
        id,
        conversation,
        source,
        tool,
        args,
        changes,
        automatic,
        rememberable,
        preapproved,
        expires: Date.now() + 90000,
      };
      return new Promise<unknown>((resolve) => {
        const timer = setTimeout(() => finish(reviewExpired), 90000);
        function finish(reply: unknown) {
          clearTimeout(timer);
          pending.delete(id);
          resolve(reply);
        }
        pending.set(id, { user, binding, proposal, finish });
      });
    },
    answer(user: string, id: string, reply: unknown, scope?: unknown) {
      const item = pending.get(id);
      if (!item || item.user !== user || item.proposal.expires <= Date.now())
        return false;
      if (scope !== undefined) {
        const p = item.proposal;
        if (
          !p.rememberable ||
          (scope !== "always" && scope !== "chat") ||
          (p.source === "page"
            ? !(
                reply &&
                typeof reply === "object" &&
                "controls" in reply &&
                Array.isArray(reply.controls)
              )
            : reply !== true)
        )
          return false;
        db?.prepare(
          "INSERT OR IGNORE INTO permissions VALUES(?,?,?,?,?,?)",
        ).run(
          company,
          user,
          scope === "chat" ? p.conversation : "",
          p.source,
          p.tool,
          item.binding,
        );
      }
      item.finish(reply);
      return true;
    },
    cancel(user: string, conversation?: string) {
      for (const entry of pending.values())
        if (
          entry.user === user &&
          (!conversation || entry.proposal.conversation === conversation)
        )
          entry.finish(false);
    },
  };
}

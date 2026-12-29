import { randomUUID } from "node:crypto";

export type Proposal = {
  id: string;
  conversation: string;
  source: string;
  tool: string;
  args: Record<string, unknown>;
  expires: number;
};

export const reviewExpired = Symbol("review expired");

export function approvals() {
  const pending = new Map<
    string,
    { user: string; proposal: Proposal; finish: (reply: unknown) => void }
  >();
  return {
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
    ) {
      if (
        !conversation ||
        [...pending.values()].some(
          (entry) =>
            entry.user === user && entry.proposal.conversation === conversation,
        )
      )
        throw Error("Review pending");
      const id = randomUUID();
      const proposal = {
        id,
        conversation,
        source,
        tool,
        args,
        expires: Date.now() + 90000,
      };
      return new Promise<unknown>((resolve) => {
        const timer = setTimeout(() => finish(reviewExpired), 90000);
        function finish(reply: unknown) {
          clearTimeout(timer);
          pending.delete(id);
          resolve(reply);
        }
        pending.set(id, { user, proposal, finish });
      });
    },
    answer(user: string, id: string, reply: unknown) {
      const item = pending.get(id);
      if (!item || item.user !== user || item.proposal.expires <= Date.now())
        return false;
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

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { openRuntime } from "./runtime.ts";

export async function probeDraft(id: string, instructions: string) {
  const dir = await mkdtemp(join(tmpdir(), "workspace-probe-"));
  try {
    const runtime = await openRuntime(dir, true, undefined, instructions);
    try {
      await runtime.send(null, "Synthetic draft check", [], {
        id,
        instructions,
      });
      for (let n = 0; n < 150; n++) {
        const [session] = await runtime.list();
        if (session?.error) break;
        if (session && !session.running && session.messages.length === 2)
          return (
            session.messages[0].text === "Synthetic draft check" &&
            session.messages[1].text === "Verified"
          );
        await wait(50);
      }
      return false;
    } finally {
      await runtime.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

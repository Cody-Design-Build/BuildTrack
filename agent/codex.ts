import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { mkdirSync, renameSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

export function deviceLogins(root: string) {
  type Flow = {
    sid: string;
    controller: AbortController;
    code?: string;
    error?: boolean;
  };
  const flows = new Map<string, Flow>();
  function profile(id: string) {
    return join(root, "employees", id, ".pi", "agent");
  }
  function connected(id: string) {
    return existsSync(join(profile(id), "auth.json"));
  }
  async function connect(
    id: string,
    flow: Flow,
    valid: () => Promise<boolean>,
  ) {
    const dir = profile(id);
    const temp = join(dir, "pending-" + crypto.randomUUID());
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const model = await ModelRuntime.create({
        authPath: temp,
        modelsStorePath: join(dir, "models-store.json"),
        modelsPath: null,
        refreshOnCreate: false,
      });
      try {
        await model.login("openai-codex", "oauth", {
          signal: AbortSignal.any([
            flow.controller.signal,
            AbortSignal.timeout(900000),
          ]),
          async prompt(p) {
            if (
              p.type !== "select" ||
              !p.options.some((x) => x.id === "device_code")
            )
              throw Error();
            return "device_code";
          },
          notify(event) {
            if (event.type === "device_code") flow.code = event.userCode;
          },
        });
      } finally {
        await model.dispose();
      }
      if (!(await valid()) || flows.get(id) !== flow) throw Error();
      renameSync(temp, join(dir, "auth.json"));
      flows.delete(id);
    } catch {
      flow.error = true;
      flow.code = undefined;
    } finally {
      rmSync(temp, { force: true });
    }
  }
  return {
    connected,
    start(id: string, sid: string, valid: () => Promise<boolean>) {
      const previous = flows.get(id);
      if (previous?.sid === sid && !previous.error) return;
      previous?.controller.abort();
      const flow = { sid, controller: new AbortController() };
      flows.set(id, flow);
      void connect(id, flow, valid);
    },
    status(id: string, sid: string) {
      const flow = flows.get(id);
      if (flow?.sid !== sid) return { connected: connected(id) };
      return {
        connected: false,
        pending: !flow.error,
        code: flow.code,
        error: flow.error,
      };
    },
    sweep(current: (sid: string) => unknown) {
      for (const [id, flow] of flows)
        if (!current(flow.sid)) {
          flow.controller.abort();
          flows.delete(id);
        }
    },
  };
}

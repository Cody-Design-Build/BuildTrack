import { randomUUID } from "node:crypto";
import { runCommand, startTerminal } from "./terminal-runner.ts";
import {
  TerminalError,
  workspaceDirectory,
  workspaceFiles,
} from "./terminal-files.ts";

type Shell = {
  id: string;
  token: string;
  output: string;
  exit?: number;
  wake?: () => void;
  process: ReturnType<typeof startTerminal>;
  idle: NodeJS.Timeout;
};

export function terminals(root: string) {
  const shells = new Map<string, Shell>();
  const jobs = new Map<
    string,
    { controller: AbortController; conversation: string }
  >();
  function close(employee: string) {
    const shell = shells.get(employee);
    if (!shell) return;
    shells.delete(employee);
    clearTimeout(shell.idle);
    shell.process.stop();
    shell.wake?.();
  }
  async function command(employee: string, text: string, conversation: string) {
    if (jobs.has(employee))
      throw new TerminalError("A script is already running.");
    const controller = new AbortController();
    jobs.set(employee, { controller, conversation });
    try {
      return await runCommand(
        await workspaceDirectory(root, employee),
        text,
        controller.signal,
      );
    } finally {
      jobs.delete(employee);
    }
  }
  async function request(employee: string, token: string, body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new TerminalError("Invalid request.");
    const value: Record<string, unknown> = { ...body };
    const { action, id, input } = value;
    if (action === "start") {
      const directory = await workspaceDirectory(root, employee);
      const previous = shells.get(employee);
      if (previous && previous.exit === undefined)
        throw new TerminalError(
          "A terminal is already open. Close it or wait 45 seconds after disconnecting.",
        );
      close(employee);
      const shell: Shell = {
        id: randomUUID(),
        token,
        output: "",
        process: startTerminal(
          directory,
          (data) => {
            shell.output += data;
            shell.wake?.();
          },
          (code) => {
            shell.exit = code;
            shell.wake?.();
          },
        ),
        idle: setTimeout(() => close(employee), 45000),
      };
      shells.set(employee, shell);
      return { id: shell.id };
    }
    if (action !== "poll" && action !== "input" && action !== "stop")
      return workspaceFiles(root, employee, value);
    const shell = shells.get(employee);
    if (!shell || shell.token !== token || shell.id !== id)
      throw new TerminalError("Terminal closed. Start a new session.");
    if (action === "stop") {
      close(employee);
      return {};
    }
    shell.idle.refresh();
    if (action === "input") {
      if (typeof input !== "string" || input.length > 65536)
        throw new TerminalError("Invalid input.");
      await shell.process.write(input);
      return {};
    }
    if (shell.wake) throw new TerminalError("A poll is already pending.");
    if (!shell.output && shell.exit === undefined)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1000);
        shell.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    shell.wake = undefined;
    if (shells.get(employee) !== shell)
      throw new TerminalError("Terminal closed.");
    const output = shell.output;
    shell.output = "";
    if (shell.exit !== undefined) close(employee);
    return { output, exit: shell.exit };
  }
  return {
    request,
    command,
    cancel(employee: string, conversation?: string) {
      const job = jobs.get(employee);
      if (
        job &&
        (conversation === undefined || job.conversation === conversation)
      )
        job.controller.abort();
    },
    revoke(token: string) {
      for (const [employee, s] of shells)
        if (s.token === token) close(employee);
    },
    sweep(
      active: (token: string) => boolean,
      memberActive: (employee: string) => boolean,
    ) {
      for (const [employee, job] of jobs)
        if (!memberActive(employee)) job.controller.abort();
      for (const [employee, s] of shells) if (!active(s.token)) close(employee);
    },
    shutdown() {
      for (const employee of shells.keys()) close(employee);
      for (const job of jobs.values()) job.controller.abort();
    },
  };
}

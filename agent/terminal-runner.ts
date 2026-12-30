import { TerminalError } from "./terminal-files.ts";
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { workerSandboxPath } from "./workers.ts";

// A systemd scope can start successfully even when a controller was not
// delegated. Check the actual limits before entering the untrusted shell.
const checkScope = `
set -eu
IFS=: read -r id controllers path < /proc/self/cgroup
cd "/sys/fs/cgroup$path"
test "$(cat memory.max)" = 536870912
test "$(cat pids.max)" = 64
read -r quota period < cpu.max
test "$quota" -le "$period"
exec "$@"
`;

function launch(
  directory: string,
  command: string | null,
  onData: (text: string) => void,
  onExit: (code: number) => void,
) {
  if (
    process.platform !== "linux" ||
    !process.getuid?.() ||
    realpathSync(directory) !== directory ||
    directory === "/"
  )
    throw Error("Invalid terminal environment");
  const interactive = command === null;
  const seconds = interactive ? 1800 : 60;
  const args = [
    "--user",
    "--scope",
    "--quiet",
    "--collect",
    "--description=BuildTrack private shell",
    "-p",
    "MemoryMax=512M",
    "-p",
    "MemorySwapMax=0",
    "-p",
    "CPUQuota=100%",
    "-p",
    "TasksMax=64",
    "-p",
    "RuntimeMaxSec=" + seconds,
    "/usr/bin/bash",
    "--noprofile",
    "--norc",
    "-c",
    checkScope,
    "limits",
    "/usr/bin/prlimit",
    "--core=0",
    "--nofile=256",
    "--fsize=67108864",
    "--",
    workerSandboxPath(),
    "--unshare-all",
    "--unshare-user",
    "--disable-userns",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--cap-drop",
    "ALL",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--ro-bind",
    "/usr/bin",
    "/usr/bin",
    "--ro-bind",
    "/usr/lib",
    "/usr/lib",
    "--ro-bind-try",
    "/usr/share/terminfo",
    "/usr/share/terminfo",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/lib",
    "/lib",
    ...(process.env.BUILDTRACK_UBUNTU === "1"
      ? ["--ro-bind", "/usr/lib64", "/usr/lib64", "--symlink", "usr/lib64", "/lib64"]
      : ["--symlink", "usr/lib", "/lib64"]),
    "--ro-bind",
    process.execPath,
    "/runtime/node",
    "--bind",
    directory,
    "/work",
    "--chdir",
    "/work",
    "--setenv",
    "PATH",
    "/runtime:/usr/bin",
    "--setenv",
    "HOME",
    "/work",
    "--setenv",
    "TERM",
    "xterm-256color",
    "--setenv",
    "LANG",
    "C.UTF-8",
    "--setenv",
    "HISTFILE",
    "/dev/null",
    ...(interactive
      ? [
          "/usr/bin/script",
          "-qefc",
          "stty rows 24 cols 80; exec /usr/bin/bash --noprofile --norc -i",
          "/dev/null",
        ]
      : ["/usr/bin/bash", "--noprofile", "--norc", "-c", command]),
  ];
  const child = spawn("/usr/bin/systemd-run", args, {
    env: {
      PATH: "/usr/bin",
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    },
  });
  let remaining = interactive ? 2_097_152 : 65_536;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    child.kill("SIGKILL");
  }
  const timeout = setTimeout(() => {
    onData("Execution timed out.\r\n");
    stop();
  }, seconds * 1000);
  child.on("error", () => onData("Cannot launch terminal.\r\n"));
  child.stdin.on("error", stop);
  for (const output of [child.stdout, child.stderr]) {
    output.setEncoding("utf8");
    output.on("data", (data: string) => {
      if (stopped) return;
      remaining -= Buffer.byteLength(data);
      if (remaining < 0) {
        onData("Output limit exceeded.\r\n");
        stop();
        return;
      }
      onData(data);
    });
  }
  child.on("close", (code) => {
    clearTimeout(timeout);
    stopped = true;
    onExit(code ?? 137);
  });
  if (!interactive) child.stdin.end();
  return {
    async write(data: string) {
      if (stopped || !child.stdin.writable)
        throw new TerminalError("Terminal closed.");
      if (child.stdin.writableLength + Buffer.byteLength(data) > 262144)
        throw new TerminalError("Terminal input is full. Try a smaller paste.");
      await new Promise<void>((resolve, reject) => {
        child.stdin.write(data, (error) => {
          if (error) reject(new TerminalError("Terminal input failed."));
          else resolve();
        });
      });
    },
    stop,
  };
}

export function startTerminal(
  directory: string,
  onData: (data: string) => void,
  onExit: (code: number) => void,
) {
  return launch(directory, null, onData, onExit);
}

export async function runCommand(
  directory: string,
  command: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let output = "";
    const task = launch(
      directory,
      command,
      (data) => {
        output += data;
      },
      (code) => {
        signal?.removeEventListener("abort", task.stop);
        if (signal?.aborted) reject(signal.reason);
        else resolve(`Exit code ${code}\n${output}`);
      },
    );
    signal?.addEventListener("abort", task.stop, { once: true });
  });
}

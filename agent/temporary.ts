// Only test and preview launchers opt in. Never send signals to a recorded PID.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const directory = join(import.meta.dirname, ".gateways.local");

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH")
      return false;
    throw error;
  }
}

function registrations() {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const active: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (!/^\d+-\d+(\.stop)?$/.test(entry)) continue;
    const [pid, parent] = entry.split(".")[0].split("-").map(Number);
    const file = join(directory, entry);
    if (!alive(pid)) {
      rmSync(file, { force: true });
      continue;
    }
    if (!alive(parent)) console.warn("Abandoned temporary gateway", pid);
    active.push(file);
  }
  return active;
}

function monitorLauncher(parent: number) {
  registrations();
  if (process.ppid !== parent) process.exit(1);
  const file = join(directory, process.pid + "-" + parent);
  writeFileSync(file, "", { flag: "wx" });
  process.once("exit", () => {
    rmSync(file, { force: true });
    rmSync(file + ".stop", { force: true });
  });
  const timer = setInterval(() => {
    if (process.ppid === parent && existsSync(file)) return;
    clearInterval(timer);
    process.kill(process.pid, "SIGTERM");
    setTimeout(() => process.exit(1), 5000).unref();
  }, 500);
  timer.unref();
}

if (!import.meta.main) {
  const owner = process.argv.find((arg) =>
    arg.startsWith("--temporary-parent="),
  );
  monitorLauncher(Number(owner?.split("=")[1]));
} else {
  const files = registrations();
  console.log(files.length, "temporary gateways in", import.meta.dirname);
  if (process.argv[2] === "--stop") {
    for (const file of files) {
      if (file.endsWith(".stop")) continue;
      try {
        renameSync(file, file + ".stop");
      } catch (error) {
        if (existsSync(file)) throw error;
      }
    }
    for (let i = 0; i < 100; i++) {
      if (!registrations().length) process.exit(0);
      await delay(100);
    }
    throw Error(
      "Gateway still running. Keep this worktree and inspect its launcher.",
    );
  }
}

import { constants as flags } from "node:fs";
import { mkdir, open, opendir, lstat, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export class TerminalError extends Error {}
export async function workspaceDirectory(root: string, id: string) {
  const directory = join(root, "employees", id, "workspace");
  if (process.env.BUILDTRACK_TERMINAL_REQUIRE_MOUNT === "1") {
    // The operator provisions a separate filesystem. Never fall back to the host disk.
    const home = join(root, "employees", id);
    await mkdir(home, { recursive: true, mode: 0o700 });
    const volume = await lstat(directory).catch(() => undefined);
    if (!volume?.isDirectory() || volume.dev === (await lstat(home)).dev)
      throw new TerminalError(
        "Private storage is not ready. Try again shortly or contact your administrator.",
      );
  } else {
    await mkdir(directory, { recursive: true, mode: 0o700 });
  }
  return directory;
}
const limit = 12 * 1024 * 1024;
const directoryFlags = flags.O_DIRECTORY | flags.O_NOFOLLOW | flags.O_RDONLY;

// Pin every directory component. A shell can replace names during any await.
export async function workspaceFiles(
  root: string,
  id: string,
  request: Record<string, unknown>,
) {
  const { action, path, data, overwrite } = request;
  if (typeof path !== "string" || path.length > 1024)
    throw new TerminalError("Invalid path.");
  const parts = path ? path.split("/") : [];
  if (
    parts.some((p) => !p || p === "." || p === ".." || /[\x00-\x1f\\]/.test(p))
  )
    throw new TerminalError("Invalid path.");
  const name = action === "list" ? "" : parts.pop();
  if (name === undefined) throw new TerminalError("Choose a file name.");
  let dir = await open(await workspaceDirectory(root, id), directoryFlags);
  const base = () => "/proc/self/fd/" + dir.fd;
  try {
    for (const part of parts) {
      const next = await open(join(base(), part), directoryFlags);
      await dir.close();
      dir = next;
    }
    const file = join(base(), name);
    if (action === "list") {
      const files = [];
      for await (const entry of await opendir(base())) {
        if (!entry.isDirectory() && !entry.isFile()) continue;
        if (files.length >= 2000)
          throw new TerminalError(
            "Too many entries. Use the shell to organize this folder.",
          );
        const stat = await lstat(join(base(), entry.name));
        if (stat.isDirectory() || stat.isFile())
          files.push({
            name: entry.name,
            directory: stat.isDirectory(),
            size: stat.size,
          });
      }
      return { files };
    }
    if (action === "mkdir") {
      await mkdir(file, { mode: 0o700 });
      return {};
    }
    if (action === "read") {
      const handle = await open(
        file,
        flags.O_RDONLY | flags.O_NONBLOCK | flags.O_NOFOLLOW,
      );
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > limit)
          throw new TerminalError("Select a regular file up to 12 MiB.");
        const buffer = Buffer.alloc(stat.size);
        let n = 0;
        while (n < buffer.length) {
          const { bytesRead } = await handle.read(
            buffer,
            n,
            buffer.length - n,
            null,
          );
          if (!bytesRead) throw new TerminalError("File changed. Try again.");
          n += bytesRead;
        }
        return { data: buffer.toString("base64") };
      } finally {
        await handle.close();
      }
    }
    if (action !== "write" || typeof data !== "string")
      throw new TerminalError("Invalid file request.");
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > limit || bytes.toString("base64") !== data)
      throw new TerminalError("Choose a file up to 12 MiB.");
    const target =
      overwrite === true ? join(base(), ".upload-" + randomUUID()) : file;
    const handle = await open(target, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      if (target !== file) await rename(target, file);
    } catch (error) {
      await unlink(target).catch(() => {});
      throw error;
    } finally {
      await handle.close();
    }
    return {};
  } catch (error) {
    if (error instanceof TerminalError) throw error;
    if (error instanceof Error && "code" in error && error.code === "EEXIST")
      throw new TerminalError("Name already exists.");
    throw new TerminalError(
      "Cannot access this file or folder. Refresh and try again.",
    );
  } finally {
    await dir.close();
  }
}

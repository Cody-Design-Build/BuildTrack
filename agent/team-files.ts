import { constants as fs } from "node:fs";
import { open, readdir } from "node:fs/promises";

const allowed = (s: unknown): s is string =>
  typeof s === "string" && !!s && !s.startsWith(".") && !/[\/\\\0]/.test(s);

// Pin each directory while opening the next component. Never follow a link on the mount.
export async function teamFiles(
  root: string,
  { parts, file }: { parts: string[]; file?: string },
) {
  if (!Array.isArray(parts) || parts.length > 64 || !parts.every(allowed))
    throw Error();
  const flags = fs.O_DIRECTORY | fs.O_NOFOLLOW;
  let dir = await open(root, flags);
  const path = () => "/proc/self/fd/" + dir.fd;
  try {
    for (const name of parts) {
      const next = await open(path() + "/" + name, flags);
      await dir.close();
      dir = next;
    }
    if (file === undefined) {
      return (await readdir(path(), { withFileTypes: true }))
        .filter((e) => allowed(e.name) && (e.isDirectory() || e.isFile()))
        .map((e) => ({ name: e.name, folder: e.isDirectory() }))
        .sort(
          (a, b) =>
            Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name),
        );
    }
    if (!allowed(file) || !/\.(pdf|jpe?g|png|heic|heif)$/i.test(file))
      throw Error();
    const handle = await open(
      path() + "/" + file,
      fs.O_NOFOLLOW | fs.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || !stat.size || stat.size > 12 * 1024 * 1024)
        throw Error();
      const data = Buffer.alloc(stat.size);
      for (let n = 0; n < data.length;) {
        const { bytesRead } = await handle.read(data, n, data.length - n, null);
        if (!bytesRead) throw Error();
        n += bytesRead;
      }
      return data;
    } finally {
      await handle.close();
    }
  } finally {
    await dir.close();
  }
}

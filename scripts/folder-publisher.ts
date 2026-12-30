import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import type { Publisher } from './file-publishing';

const segment = (part: string) => part.length > 0 && !part.startsWith('.') && !/[\\/\x00-\x1f]/.test(part);
const flags = constants.O_DIRECTORY | constants.O_NOFOLLOW;

// Operator-controlled local directories only. A sync client handles remote delivery.
export async function folderPublisher(root: string, state: string): Promise<Publisher> {
  const privateDir = await realpath(state);
  if (
    !isAbsolute(root) ||
    root === sep ||
    (await realpath(root)) !== root ||
    privateDir === root ||
    privateDir.startsWith(root + sep) ||
    root.startsWith(privateDir + sep)
  )
    throw Error('Unsafe folder configuration');
  return async (target, name, bytes) => {
    const parts = target.path.slice(1).split('/');
    if (!target.path.startsWith('/') || !parts.every(segment) || !segment(name))
      throw Error('Invalid folder or filename');
    let dir = await open(root, flags);
    let path = root;
    // Pin the destination while traversing on Linux, including when sync renames a folder.
    const location = () => (process.platform === 'linux' ? '/proc/self/fd/' + dir.fd : path);
    try {
      for (const part of parts) {
        const next = await open(location() + '/' + part, flags);
        await dir.close();
        dir = next;
        path = resolve(path, part);
      }
      if ((await realpath(location())) !== path) throw Error('Folder changed');
      const destination = location() + '/' + name;
      const temp = privateDir + '/' + randomUUID() + '.part';
      const staging = await open(temp, 'wx', 0o600);
      try {
        try {
          await staging.writeFile(bytes);
          await staging.sync();
        } finally {
          await staging.close();
        }
        // Atomic create on the same filesystem. A racing writer can never be replaced.
        try {
          await link(temp, destination);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
      } finally {
        await unlink(temp);
      }
      const saved = await open(destination, constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await saved.stat();
        if (!stat.isFile() || stat.size !== bytes.length || !(await saved.readFile()).equals(bytes))
          throw Error('Destination conflict');
        const digest = createHash('sha256').update(bytes).digest('hex');
        return { local: true as const, path: target.path + '/' + name, digest };
      } finally {
        await saved.close();
      }
    } finally {
      await dir.close();
    }
  };
}

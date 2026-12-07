// Stored files from the command line: tag files and link files to a record.
// Each subcommand calls the Files plugin's tools (src/plugins/files/tools.ts).
import { UsageError } from './errors';
import type { Connection } from './mcp';
import { asJson, need, out, session, type Command, type Values } from './shell';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Parses `<collection>/<id>`, e.g. `jobs/j1` or `bills/b2`. */
function parseRecord(raw: string): { collection: string; id: string } {
  const at = raw.indexOf('/');
  if (at < 1 || at === raw.length - 1) throw new UsageError(`Give a record as <collection>/<id>, e.g. jobs/j1 (got "${raw}").`);
  return { collection: raw.slice(0, at), id: raw.slice(at + 1) };
}

const FILES: Record<string, { tools: string[]; args: [number, number]; options: string[]; run(conn: Connection, v: Values, args: string[]): Promise<void> }> = {
  tag: {
    tools: ['tag_files'],
    args: [2, 21],
    options: ['remove', 'label'],
    async run(conn, v, [file, ...tags]) {
      const remove = v.remove === true;
      const tool = remove ? 'untag_files' : 'tag_files';
      await need(conn, tool);
      const r = (await conn.call(tool, { files: [file], tags })) as { changed: boolean; files?: string[] };
      if (v.json) return out(asJson(r));
      const name = r.files?.[0] ?? file;
      out(r.changed ? `${remove ? 'Removed' : 'Added'} ${tags.join(', ')} ${remove ? 'from' : 'on'} ${name}.` : `No change to ${name}.`);
    },
  },
  link: {
    tools: ['link_files'],
    args: [2, 2],
    options: ['remove', 'label'],
    async run(conn, v, [file, record]) {
      const remove = v.remove === true;
      const tool = remove ? 'unlink_files' : 'link_files';
      await need(conn, tool);
      const target = parseRecord(record);
      const r = (await conn.call(tool, remove ? { files: [file], from: target } : { files: [file], to: target })) as { changed: boolean; files?: string[]; to?: string };
      if (v.json) return out(asJson(r));
      const name = r.files?.[0] ?? file;
      out(r.changed ? `${remove ? 'Unlinked' : 'Linked'} ${name} ${remove ? 'from' : 'to'} ${r.to ?? record}.` : `No change to ${name}.`);
    },
  },
};

const FILES_USAGE: Record<string, string> = {
  tag: 'buildtrack files tag <file id> <tag>… [--remove]',
  link: 'buildtrack files link <file id> <collection>/<id> [--remove]',
};

export const FILES_COMMANDS: Record<string, Command> = {
  files: {
    usage: 'files tag <file> <tag>… [--remove] | link <file> <collection>/<id> [--remove]',
    about: [
      'Tag and link BuildTrack stored files.',
      'tag adds one or more tags to a stored file (stored:…); --remove takes them off.',
      'link links a stored file to a record (<collection>/<id>, e.g. jobs/j1); --remove unlinks it.',
    ].join('\n'),
    example: 'files tag stored:f1 Plans',
    options: { remove: { type: 'boolean' }, label: { type: 'string' }, json: { type: 'boolean' } },
    args: [1, 22],
    run: (v, [sub, ...args]) => {
      const spec = Object.prototype.hasOwnProperty.call(FILES, sub) ? FILES[sub] : undefined;
      if (!spec) throw new UsageError(`files takes tag or link, not "${sub}".`);
      const [least, most] = spec.args;
      if (args.length < least || args.length > most) throw new UsageError(`files ${sub} ${least === most ? `needs ${plural(least, 'argument')}` : least > 0 ? `needs at least ${plural(least, 'argument')}` : `takes at most ${plural(most, 'argument')}`}: ${FILES_USAGE[sub]}.`);
      const wrong = Object.keys(v).filter((k) => k !== 'json' && v[k] !== undefined && !spec.options.includes(k));
      if (wrong.length) throw new UsageError(`files ${sub} doesn't take ${wrong.map((k) => `--${k}`).join(' or ')}.`);
      return session(v, async (conn) => {
        await need(conn, ...spec.tools);
        await spec.run(conn, v, args);
      });
    },
  },
};

// The name of a file or folder BuildTrack writes into Dropbox: the person's own, refused rather
// than changed when Dropbox can't take it. The server checks it before building any path; the
// browser checks it first only to say so sooner. No Node or browser imports: both use this file.
//
// From Dropbox: a path "may not end with a slash or whitespace" (docs.dropboxapi.com/dropbox-api/
// docs/technical-reference/request-response-formats, Path formats); "/" and "\" are always
// disallowed, a name may not end in a space, or in a period on Windows, and a path must be fewer
// than 260 characters, counted as UTF-16 (help.dropbox.com/organize/file-names); desktop.ini,
// thumbs.db, .ds_store, icon\r, .dropbox and .dropbox.attr, and temporary files starting "~$" or
// ".~", are never synced (help.dropbox.com/sync/files-not-syncing).
//
// BuildTrack also refuses characters that make a name deceive: C1 controls, line and paragraph
// separators, bidirectional overrides and isolates, broken surrogates, and invisible characters
// (zero-width spaces and joiners, the word joiner, a byte order mark, soft hyphens), except a
// joiner inside an emoji sequence. Look-alike slashes and dots (∕, ／, ․) stay allowed: inside
// one name they are ordinary characters, and Dropbox treats them so (the path is built here, so
// they can't add a folder).

/** Dropbox counts a path's characters as UTF-16, as JavaScript does: a path is at most this long. */
export const PATH_MAX = 259;
const IGNORED = new Set(['desktop.ini', 'thumbs.db', '.ds_store', '.dropbox', '.dropbox.attr']);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Bidirectional embeddings, overrides and isolates: they make "plan\u202Efdp.exe" read as "planexe.pdf". */
const BIDI = /[\u202a-\u202e\u2066-\u2069]/;
/** Characters that show nothing: zero-width space, non-joiner and joiner, word joiner, byte order mark, soft hyphen. Two names that look alike can differ by one. */
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff\u00ad]/;
/** A zero-width joiner between two emoji (👨‍👩‍👧, 🏳️‍🌈): part of the picture, not hidden, so the only place one is taken. */
const EMOJI_JOIN = /(\p{Extended_Pictographic}[\u{fe0f}\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})/gu;
/** Half of a UTF-16 surrogate pair on its own: not a character at all. */
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Why Dropbox can't take this as a file or folder name, in words for people; undefined when it can. */
export function nameProblem(name: string): string | undefined {
  if (!name.trim()) return 'A name is needed.';
  if (/[/\\]/.test(name)) return 'A name can\'t contain / or \\.';
  if (CONTROL.test(name)) return 'A name can\'t contain tabs, line breaks or other control characters.';
  if (BIDI.test(name)) return 'A name can\'t contain characters that reverse the direction of text: they can make a name read as something else.';
  if (LONE.test(name)) return 'A name can\'t contain a broken character (half of a pair).';
  if (INVISIBLE.test(name.replace(EMOJI_JOIN, '$1'))) return 'A name can\'t contain invisible characters (zero-width spaces and joiners, soft hyphens): they make two names that look the same differ.';
  if (name === '.' || name === '..') return `“${name}” can't be a name.`;
  if (name !== name.trimStart()) return 'A name can\'t start with a space.';
  if (/[\s.]$/.test(name)) return 'A name can\'t end with a space or a period.';
  if (IGNORED.has(name.toLowerCase())) return `Dropbox doesn't keep files called ${name}.`;
  if (name.startsWith('~$') || name.startsWith('.~')) return 'Dropbox treats names starting “~$” or “.~” as temporary files and doesn\'t sync them.';
  if (name.length > PATH_MAX) return `A name is at most ${PATH_MAX} characters.`;
  return undefined;
}

/** `name` inside the folder at `parent` (a Dropbox path from the root, e.g. "/Jobs/2243 Lincoln"), or why Dropbox can't take it. */
export function childPath(parent: string, name: string): { path: string } | { problem: string } {
  const problem = nameProblem(name);
  if (problem) return { problem };
  const path = `${parent}/${name}`;
  if (path.length > PATH_MAX) return { problem: `The folder's path and this name come to ${path.length} characters; Dropbox takes at most ${PATH_MAX}. Use a shorter name.` };
  return { path };
}

/**
 * Whether two folder names are the same folder to a person: Dropbox ignores case, and a folder
 * made by hand with a space at either end is the one meant. Used only to find a folder that is
 * already there; a miss just means Dropbox reports the conflict and BuildTrack adopts the folder
 * then, so it never decides what anyone may see.
 */
export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The folder among `folders` that holds a template subfolder: the one BuildTrack stored (`id`), whatever it is called now, else the one with its name. */
export const findSubfolder = <F extends { id: string; name: string }>(folders: readonly F[], name: string, id?: string): F | undefined =>
  (id ? folders.find((f) => f.id === id) : undefined) ?? folders.find((f) => sameName(f.name, name));

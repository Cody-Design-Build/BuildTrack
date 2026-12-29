// Reads a kit uploaded in Settings → Document templates (the zip Download kit makes, edited):
// unzips it, finds the kit's folder inside, leaves out what BuildTrack writes fresh for every kit
// (GUIDE.md, samples/, preview.html), checks the rest (checkBundle, its pages against the data
// sources of the features that are on) and names every file by its
// hash, ready to keep as a version. No browser APIs, so the tests run it as the screen does; the
// screen stores the images and fonts (src/files.ts) and saves the version.
import { unzipSync } from 'fflate';
import type { BundleProblem } from '../../core/documents/bundle';
import { checkBundle, type CheckSources } from '../../core/documents/check';
import { MAX_BUNDLE, MAX_BUNDLE_FILE, leftOut, mb, partOf, type BundleInput } from '../../core/documents/bundle-check';
import { assetType, STANDARD_FONT_FILES, storedFileId, type NewBundleFiles } from '../../core/documents/bundle';
import { sha256 } from '../../core/documents/sha256';
import { KIT } from './layout';


/** A kit read from a zip: its files by path inside the kit (templates and the stylesheet as text), and what's wrong with it. */
export interface ReadKit {
  files: Record<string, string | Uint8Array>;
  problems: BundleProblem[];
}

/** The folder inside the zip that holds the kit: where documents/document.mustache or theme/style.css is. */
function kitRoot(paths: string[]): string {
  const markers = [`${KIT.templates}${KIT.layout}.mustache`, KIT.css];
  const found = paths.filter((p) => markers.some((m) => p === m || p.endsWith(`/${m}`))).sort((a, b) => a.length - b.length)[0];
  if (!found) return '';
  const marker = markers.find((m) => found === m || found.endsWith(`/${m}`))!;
  return found.slice(0, found.length - marker.length);
}

/** Unzips and checks a kit, its pages against `sources` (the features that are on). Nothing is kept: a kit whose problems include one that stops is refused. */
export function readKitZip(zip: Uint8Array, sources?: CheckSources): ReadKit {
  const problems: BundleProblem[] = [];
  if (zip.length > MAX_BUNDLE + MAX_BUNDLE_FILE) return { files: {}, problems: [{ path: '', what: `The zip is ${mb(zip.length)}; a bundle can be at most ${mb(MAX_BUNDLE)}.`, stops: true }] };
  let total = 0;
  const tooBig: Record<string, number> = {}; // left packed: the check reports their size
  let unzipped: Record<string, Uint8Array>;
  try {
    // sizes are checked before anything is unpacked, so a zip that unpacks to far more is never held
    unzipped = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith('/') || leftOut(f.name.split('/').slice(1).join('/')) || leftOut(f.name)) return false;
        total += f.originalSize;
        if (f.originalSize > MAX_BUNDLE_FILE) {
          tooBig[f.name] = f.originalSize;
          return false;
        }
        return total <= MAX_BUNDLE;
      },
    });
  } catch (e) {
    return { files: {}, problems: [{ path: '', what: `This isn't a zip BuildTrack can read (${e instanceof Error ? e.message : String(e)}). Upload the zip Download kit makes, with your changes.`, stops: true }] };
  }
  if (total > MAX_BUNDLE) return { files: {}, problems: [{ path: '', what: `The bundle unpacks to more than ${mb(MAX_BUNDLE)}, the most it can be.`, stops: true }] };
  const root = kitRoot(Object.keys(unzipped));
  const files: Record<string, string | Uint8Array> = {};
  const decode = new TextDecoder('utf-8', { fatal: true });
  for (const [name, bytes] of Object.entries(unzipped)) {
    if (!name.startsWith(root)) continue;
    const path = name.slice(root.length);
    if (leftOut(path)) continue;
    const part = partOf(path);
    if (part !== 'asset' && part !== 'unused') {
      try {
        files[path] = decode.decode(bytes).replace(/^﻿/, '');
      } catch {
        problems.push({ path, what: "isn't UTF-8 text. Save it as UTF-8 and upload again.", stops: true });
      }
    } else files[path] = bytes;
  }
  const input: BundleInput = Object.fromEntries(Object.entries(files).map(([p, c]) => [p, typeof c === 'string' ? c : { size: c.length }]));
  for (const [name, size] of Object.entries(tooBig)) if (name.startsWith(root)) input[name.slice(root.length)] = { size };
  return { files, problems: [...problems, ...checkBundle(input, sources)] };
}

/** One image or font to store in the `files` bucket before the version is saved. */
export interface Upload {
  fileId: string;
  type: string;
  bytes: Uint8Array;
}

/**
 * A checked kit's files named by their hash, ready for addBundleVersion, and the images and fonts to
 * store first (`have`: the file ids the company keeps already, which aren't stored again; nor are
 * Standard's Inter files). Files BuildTrack doesn't use are left out.
 */
export function bundleFilesOf(files: Record<string, string | Uint8Array>, have: Set<string>, uploaded: string): { files: NewBundleFiles; uploads: Upload[] } {
  const out: NewBundleFiles = {};
  const uploads: Upload[] = [];
  for (const [path, content] of Object.entries(files)) {
    const part = partOf(path);
    if (part === 'unused') continue;
    const id = sha256(content);
    if (typeof content === 'string') out[path] = { id, text: content };
    else if (STANDARD_FONT_FILES[id]) out[path] = { id };
    else {
      const fileId = storedFileId(id);
      out[path] = { id, file: { fileId, name: path, type: assetType(path), size: content.length, uploaded } };
      if (!have.has(id) && !uploads.some((u) => u.fileId === fileId)) uploads.push({ fileId, type: assetType(path), bytes: content });
    }
  }
  return { files: out, uploads };
}

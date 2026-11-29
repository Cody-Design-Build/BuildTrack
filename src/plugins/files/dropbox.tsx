// Dropbox on the Files screens: thumbnails (asked for in batches of 25 and kept for the session),
// Open (a temporary link in a new tab) and Open in Dropbox (the file on dropbox.com). The bytes of
// a file never pass through BuildTrack; only thumbnails do, which are small.
import { useEffect, useReducer } from 'react';
import { FileText, Folder as FolderIcon, Image as ImageIcon } from 'lucide-react';
import { THUMBNAILS_MAX, type ThumbnailSize } from '../../files-server/api';
import { askFiles } from './client';
import type { FileRef } from './types';

// by `${size}:${id}`: a data URL, or null when Dropbox made none (not an image it converts, too big, or outside)
const thumbs = new Map<string, string | null>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Thumbnails of these Dropbox files (ids), asked for once each: a lookup that is undefined until one arrives. */
export function useThumbnails(ids: string[], size: ThumbnailSize): (id: string) => string | undefined {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const key = ids.join('\n');
  useEffect(() => {
    listeners.add(redraw);
    const missing = ids.filter((id) => !asked.has(`${size}:${id}`));
    for (let i = 0; i < missing.length; i += THUMBNAILS_MAX) {
      const batch = missing.slice(i, i + THUMBNAILS_MAX);
      batch.forEach((id) => asked.add(`${size}:${id}`));
      askFiles({ op: 'thumbnails', ids: batch, size })
        .then((r) => {
          for (const id of batch) thumbs.set(`${size}:${id}`, null);
          for (const t of r.thumbnails) thumbs.set(`${size}:${t.id}`, `data:image/jpeg;base64,${t.jpeg}`);
        })
        .catch(() => batch.forEach((id) => asked.delete(`${size}:${id}`))) // asked again next time they're drawn
        .finally(changed);
    }
    return () => void listeners.delete(redraw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, size]);
  return (id) => thumbs.get(`${size}:${id}`) ?? undefined;
}

/** A row's picture: the thumbnail when there is one, else an icon for its kind. */
export function Thumb({ src, kind, type }: { src?: string; kind: 'file' | 'folder'; type?: string }) {
  if (src) return <img src={src} alt="" className="size-8 shrink-0 rounded border bg-muted object-cover" />;
  const Icon = kind === 'folder' ? FolderIcon : type?.startsWith('image/') ? ImageIcon : FileText;
  return <span className="inline-flex size-8 shrink-0 items-center justify-center"><Icon size={16} className="text-muted-foreground" /></span>;
}

const encoded = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** The item on dropbox.com: a folder opens there, a file opens in its folder's preview. */
export function dropboxWebUrl(item: { kind: 'file' | 'folder'; path: string }): string {
  if (item.kind === 'folder') return `https://www.dropbox.com/home${encoded(item.path)}`;
  const cut = item.path.lastIndexOf('/');
  return `https://www.dropbox.com/home${encoded(item.path.slice(0, cut))}?preview=${encodeURIComponent(item.path.slice(cut + 1))}`;
}

/**
 * Opens the file in a new tab from a temporary link. The tab opens at once, while the click still
 * counts, and goes to the link when it arrives. Returns the link when the browser blocked the tab,
 * so the screen can offer it.
 */
export async function openFile(dropboxId: string): Promise<string | undefined> {
  const tab = window.open('', '_blank');
  try {
    const { url } = await askFiles({ op: 'link', id: dropboxId });
    if (!tab) return url;
    tab.opener = null;
    tab.location.href = url;
    return undefined;
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/** A file's kind in words, from its type or extension: "PDF", "JPEG image", "DWG file". */
export function kindWords(name: string, type: string): string {
  if (type === 'application/pdf') return 'PDF';
  if (type.startsWith('image/')) return `${type.slice(6).toUpperCase()} image`;
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  return ext ? `${ext.toUpperCase()} file` : 'File';
}

/** The folder a Dropbox path is in: '/Jobs/2243 Lincoln/A101.pdf' → '/Jobs/2243 Lincoln'. */
export const folderOfPath = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

/** Under a Dropbox file's name in a list: its folder, or that it is missing and where it was last seen. */
export function DropboxPlace({ facts }: { facts: FileRef }) {
  if (facts.missing) return <div className="text-xs text-destructive break-all">Missing in Dropbox, last seen in {folderOfPath(facts.path)}</div>;
  return facts.path ? <div className="text-xs text-muted-foreground break-all">{folderOfPath(facts.path)}</div> : null;
}

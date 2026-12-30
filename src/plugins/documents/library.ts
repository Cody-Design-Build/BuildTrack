import type { Db } from '../../data';
import { STANDARD } from '../../documents/standard';
import { STANDARD_PAGES } from '../../documents/standard/pages';
import { KIT, bundleFiles, fontFiles, pagePath, templatePath } from '../../documents/kit/layout';
import { STANDARD_FONT_FILES, addBundleVersion, type NewBundleFiles, type BundleVersion } from '../../core/documents/bundle';
import { checkBundle, type CheckSources } from '../../core/documents/check';
import { sha256 } from '../../core/documents/sha256';
import { meOf } from '../../model';

export interface Entry { id: string; label: string; page: boolean }
export const pathOf = (item: Entry) => item.page ? pagePath(item.id) : templatePath(item.id);
export const standardText = (item: Entry) => item.page ? STANDARD_PAGES.written[item.id] : STANDARD.document;

export function libraryFiles(db: Db, version?: BundleVersion): NewBundleFiles {
  const files: NewBundleFiles = {};
  if (version) {
    const records = new Map(db.bundleFiles.map(f => [f.id, f]));
    for (const [path, id] of Object.entries(version.files)) files[path] = records.get(id) ?? { id };
  } else {
    for (const [path, text] of Object.entries(bundleFiles(STANDARD))) files[path] = { id: sha256(text), text };
    for (const [id, font] of Object.entries(STANDARD_FONT_FILES)) {
      if (fontFiles(STANDARD).includes(font.name)) files[KIT.assets + font.name] = { id };
    }
  }
  return files;
}

export function editVersion(db: Db, files: NewBundleFiles, item: Entry, text: string, sources: CheckSources) {
  const next: NewBundleFiles = { ...files, [pathOf(item)]: { text, id: sha256(text) } };
  const problems = checkBundle(Object.fromEntries(Object.entries(next).map(([path, f]) =>
    [path, f.text ?? { size: f.file?.size ?? STANDARD_FONT_FILES[f.id]?.size ?? 0 }])), sources);
  return addBundleVersion(db, next, { note: 'Edited ' + item.label, createdBy: meOf(db)?.id ?? '',
    created: new Date().toISOString(), problems });
}

// Keep user-entered wording literal, even when it contains template punctuation.
const intro = /<p class="bd-library-intro bd-multiline">([\s\S]*?)<\/p>/;
function decode(value: string) {
  return value.split('<br>').join('\n').split('&lt;').join('<').split('&gt;').join('>')
    .split('&#123;').join('{').split('&#125;').join('}').split('&amp;').join('&');
}
function literal(value: string) {
  return value.split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;')
    .split('{').join('&#123;').split('}').join('&#125;').split('\n').join('<br>');
}
const heading = /<div class="bd-kind">(\{\{type\}\}|[^<{]*)<\/div>/;
export function headingOf(text: string) {
  const title = text.match(heading)?.[1];
  return title === undefined ? undefined : title === '{{type}}' ? '' : decode(title);
}
export function withHeading(text: string, value: string) {
  return text.replace(heading, () => '<div class="bd-kind">' + (literal(value) || '{{type}}') + '</div>');
}
export const introduction = (text: string) => decode(text.match(intro)?.[1] ?? '');
export function withIntroduction(text: string, value: string) {
  const escaped = literal(value);
  const paragraph = value ? '<p class="bd-library-intro bd-multiline">' + escaped + '</p>' : '';
  if (intro.test(text)) return text.replace(intro, () => paragraph);
  return text.includes('<section class="bd-parties">') ? text.replace('<section class="bd-parties">', match => paragraph + match) : paragraph + text;
}

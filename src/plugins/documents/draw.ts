// Draws a draft package's parts for its page's preview: each part found (./packages.ts) and drawn
// on its own with the bundle (src/documents/assemble.ts), as the PDF function draws them, so the
// preview shows each part's own pages. What can't be drawn is kept, with its warnings, so the page
// can show it and offer to remove it. No React; micromark comes with it, so only the package page
// (loaded lazily) and tests load it.
import { mergeFields } from '../../core/documents/merge';
import type { DataAt } from '../../core/documents/data';
import type { Bundle } from '../../documents/render';
import { drawParts, type DrawnPart } from '../../documents/assemble';
import { partType, resolvePackage, type PackageContext } from './packages';
import type { DocPackage, DocumentsDb, PackagePart } from './types';

/** A part of the package as the preview shows it: drawn (a page, or a file only the PDF holds), or not, and what to know about it. */
export interface DrawnPackagePart {
  record: PackagePart;
  name: string;
  type: string;
  drawn?: DrawnPart;
  warnings: string[];
}

/** Every part of `pkg` drawn with `bundle`, fonts loading from `fonts`, with the package's own warnings. */
export function drawPackage(db: DocumentsDb, ctx: PackageContext, pkg: DocPackage, bundle: Bundle, fonts = 'data:'): { at: DataAt; parts: DrawnPackagePart[]; warnings: string[] } {
  const state = resolvePackage(db, ctx, pkg);
  const fields = mergeFields(db, state.at);
  const data = Object.fromEntries(ctx.sources.map((s) => [s.id, s.build(db, state.at)]));
  const parts = state.parts.map(({ record, name, resolved, warnings }): DrawnPackagePart => {
    const type = partType(record.part);
    if (!resolved) return { record, name, type, warnings };
    const out = drawParts([resolved], fields, data, bundle, fonts);
    return { record, name, type, drawn: out.parts[0], warnings: [...warnings, ...out.warnings] };
  });
  return { at: state.at, parts, warnings: state.warnings };
}

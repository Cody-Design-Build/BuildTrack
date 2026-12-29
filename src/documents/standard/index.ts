// Standard: the built-in bundle, the document look every company starts with. Its stylesheet names
// Inter's files as fonts/<file>; whoever draws a document points them at its copies (withFiles in ../inline).
import type { Bundle } from '../render';
import document from './document.mustache?raw';
import cell from './cell.mustache?raw';
import css from './style.css?raw';

/** A file's last newline would print between table cells, so templates are read without it. */
const template = (text: string) => text.replace(/\n$/, '');

export const STANDARD: Bundle = { document: template(document), partials: { cell: template(cell) }, css };

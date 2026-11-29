// Standard's fonts for the server, built into the function as data: URLs (`?inline`, as Vite reads
// it), so the render needs no file system and loads nothing. Keyed by the path style.css names.
import cyrillicExt from '@fontsource-variable/inter/files/inter-cyrillic-ext-wght-normal.woff2?inline';
import cyrillic from '@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2?inline';
import greekExt from '@fontsource-variable/inter/files/inter-greek-ext-wght-normal.woff2?inline';
import greek from '@fontsource-variable/inter/files/inter-greek-wght-normal.woff2?inline';
import vietnamese from '@fontsource-variable/inter/files/inter-vietnamese-wght-normal.woff2?inline';
import latinExt from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?inline';
import latin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline';

export const STANDARD_FONTS: Record<string, string> = {
  'fonts/inter-cyrillic-ext-wght-normal.woff2': cyrillicExt,
  'fonts/inter-cyrillic-wght-normal.woff2': cyrillic,
  'fonts/inter-greek-ext-wght-normal.woff2': greekExt,
  'fonts/inter-greek-wght-normal.woff2': greek,
  'fonts/inter-vietnamese-wght-normal.woff2': vietnamese,
  'fonts/inter-latin-ext-wght-normal.woff2': latinExt,
  'fonts/inter-latin-wght-normal.woff2': latin,
};

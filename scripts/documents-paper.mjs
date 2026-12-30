// Where the paper sits on a document's page in the app, measured in the guard's windows (headless
// Chromium, 900 px tall) on all 42 sample documents with a page, which give the same numbers at
// each width. `left` is the paper's left edge from the left of the page's content column
// (main .page .detail, inside its padding), `width` its width, in CSS px.
//
// In the 2-column Customize-first Document workspace (`xl:grid-cols-[312px_minmax(0,1fr)] gap-4`):
// - At 1440 px (`>= 1280 px`, content column 1152 px): 312 px left customizer + 16 px gap leaves
//   an 824 px preview column, centering the full 816 px (8.5 in US Letter) paper at left = 332 px
//   (312 + 16 + 4).
// - At 1024 px (`< 1280 px`, content column 736 px): columns stack cleanly so the preview stays
//   full width (816 px paper scaled to 736 px at left = 0 px).
//
// The guard compares the app's frame with these, so a frame that moves or narrows the paper fails
// even though the reference is drawn in a column as wide as the frame.
export const PAPER_BOX = {
  1440: { left: 332, width: 816 },
  1024: { left: 0, width: 736 },
};

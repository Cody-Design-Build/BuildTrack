// Where the paper sits on a document's page in the app before documents moved into a frame: `main`
// at ef9564f, built from its own checkout with its own `npm ci` (nothing from the branch the guard
// checks), measured in the guard's windows (headless Chromium, 900 px tall) on all 42 sample
// documents with a page, which gave the same numbers at each width. `left` is the paper's left edge
// from the left of the page's content column (main .page .detail, inside its padding), `width` its
// width, in CSS px; the column was 1152 px wide at 1440 and 736 px at 1024. The guard compares the
// app's frame with these, so a frame that moves or narrows the paper fails even though the reference
// is drawn in a column as wide as the frame. Measure them again only if main's page layout changes.
export const PAPER_BOX = {
  1440: { left: 168, width: 816 },
  1024: { left: 4, width: 728 },
};

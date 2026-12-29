// The two formatting helpers scripts/reference/DocumentView.tsx calls, frozen as they were when it
// was copied: `money` from src/model.ts and `longDate` from src/core/documents/model.ts. The
// reference draws with these, so a change to the app's own helpers moves only the Standard side.
// scripts/documents-parity.mjs points the reference's two imports here.

export const money = (n: number, cents = false) =>
  (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });

/** "March 3, 2027" from a yyyy-mm-dd date (or the date part of a stored datetime). */
export const longDate = (ymd?: string) => (ymd ? new Date(`${ymd.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '');

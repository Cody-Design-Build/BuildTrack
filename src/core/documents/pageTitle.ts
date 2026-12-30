/** Preserve the stored page key across the title change. */
export const pageTitle = (name: string) => name === 'construction-agreement'
  ? 'Home Improvement Contract'
  : name.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase());

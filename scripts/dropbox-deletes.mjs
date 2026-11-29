// Dropbox's delete routes (files/delete_v2, files/delete_batch, files/permanently_delete,
// file_requests/delete…), as text in a bundle. BuildTrack never deletes in Dropbox, so the Files
// service must name none: scripts/build-agent.mjs and scripts/files.test.ts check api/_files.mjs.
export const DROPBOX_DELETE = /\b[a-z_]+\/(?:[a-z_]+\/)*(?:permanently_)?delete(?:_v2|_batch|_all_closed)?\b|\bdelete_(?:v2|batch|all_closed)\b|\bpermanently_delete\b/;

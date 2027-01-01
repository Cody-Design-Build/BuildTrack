// Only these Workspace actions may use the supervisor's privileged connector route.
// Each must also be advertised for the same connection as the preview operation.
export const workspaceEdits = new Set([
  "drive_create",
  "drive_rename",
  "drive_move",
  "docs_append",
  "docs_replace_text",
  "slides_replace_text",
  "slides_add",
  "sheets_write",
  "calendar_create_event",
  "calendar_update_event",
  "contacts_create",
  "contacts_update",
]);

// Core area hooks for backup checkpoints (kept separate from backups.ts to avoid a circular
// dependency with src/seed.ts, matching money-in/area.ts and documents/area.ts).
import type { BackupCheckpoint } from '../../data';
import type { CoreArea } from '../areas';

export const backupsArea: CoreArea = {
  id: 'core.backups',
  filesInUse: (db) => (db.backupCheckpoints ?? []).map((c) => c.file.fileId),
  describe: (entry) => {
    if (entry.collection !== 'backupCheckpoints') return undefined;
    const cp = (entry.after ?? entry.before) as BackupCheckpoint | undefined;
    const name = cp?.name ? `"${cp.name}"` : 'checkpoint';
    if (entry.op === 'insert') return `Saved backup checkpoint ${name}`;
    if (entry.op === 'delete') return `Deleted backup checkpoint ${name}`;
    return `Updated backup checkpoint ${name}`;
  },
};

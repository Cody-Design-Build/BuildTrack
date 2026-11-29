// The files the Files page lists, for every screen that shows or counts them: the page and
// Settings → Files read this one list, so a count never includes a file the page leaves out.
import { useMemo } from 'react';
import { useStoreOf } from '../../store';
import { useNotable } from '../../notable';
import { fileUses, usePlugins } from '../registry';
import { fileEntries } from './files';
import type { FilesDb } from './types';

export function useFileEntries() {
  const { db } = useStoreOf<FilesDb>();
  const plugins = usePlugins();
  const notable = useNotable();
  const uses = useMemo(() => fileUses(db), [db, plugins]); // fileUses reads the plugins that are on
  const entries = useMemo(() => fileEntries(db, notable, uses), [db, notable, uses]);
  return { uses, entries };
}

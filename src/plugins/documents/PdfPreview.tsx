import { useEffect, useState } from 'react';
import { PdfSheets } from '../../components/PdfSheets';
import type { PdfAsk } from '../../documents/pdf-client';
import { getFile } from '../../files';
import { workspacePdf } from './DownloadPdf';
import type { DocumentsDb } from './types';

async function load(source: PdfAsk | string, db: DocumentsDb, signal?: AbortSignal) {
  if (typeof source === 'string') {
    const file = await getFile(source);
    if (!file) throw Error('The saved PDF is unavailable.');
    return { file, warnings: [] };
  }
  const reply = await workspacePdf(source, db);
  signal?.throwIfAborted();
  const response = await fetch(reply.url, { signal });
  if (!response.ok) throw Error('Could not load the PDF.');
  return { file: await response.blob(), warnings: reply.warnings };
}


export async function reviewPdf(source: PdfAsk | string, db: DocumentsDb) {
  const { file, warnings } = await load(source, db);
  if (warnings?.length) throw Error(warnings.join(' '));
  const pdf = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return [{ title: 'Document', html: '', pdf }];
}

export function PdfPreview({ source, db }: { source: PdfAsk | string; db: DocumentsDb }) {
  const key = JSON.stringify(source);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ db: DocumentsDb; key: string; file: Blob; warnings?: string[] }>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult(undefined);
    setProblem('');
    const timer = setTimeout(async () => {
      try {
        const { file, warnings } = await load(source, db, signal);
        if (!signal.aborted) setResult({ db, key, file, warnings });
      } catch (e) {
        if (!signal.aborted) setProblem(e instanceof Error ? e.message : 'PDF unavailable.');
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, db, attempt]); // The key captures the complete request, including recipient and parts.
  if (problem) return <p role="alert">{problem} <button className="btn" onClick={() => retry(n => n + 1)}>Retry preview</button></p>;
  if (!result || result.db !== db || result.key !== key) return <p role="status">Preparing PDF preview…</p>;
  return <>
    {result.warnings?.map((warning, i) => <p key={i} role="alert">{warning}</p>)}
    <PdfSheets file={result.file} />
  </>;
}

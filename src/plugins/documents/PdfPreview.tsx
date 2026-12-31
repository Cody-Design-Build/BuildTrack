import { useEffect, useState } from 'react';
import { currentCompany } from '../../cloud';
import { PdfSheets, preparePdfEngine } from '../../components/PdfSheets';
import type { PdfAsk } from '../../documents/pdf-client';
import { getFile } from '../../files';
import { workspacePdf } from './DownloadPdf';
import type { DocumentsDb } from './types';

// Reuse only the exact cached server reply, within its workspace revision and link lifetime.
const files = new WeakMap<import('../../agent/sdk').PdfReply, Blob>();

async function load(source: PdfAsk | string, db: DocumentsDb, signal?: AbortSignal) {
  if (typeof source === 'string') {
    const file = await getFile(source);
    if (!file) throw Error('The saved PDF is unavailable.');
    return { file, warnings: [] };
  }
  const reply = await workspacePdf(source, db);
  signal?.throwIfAborted();
  const cached = files.get(reply);
  if (cached) return { file: cached, warnings: reply.warnings };
  const response = await fetch(reply.url, { signal });
  if (!response.ok) throw Error('Could not load the PDF.');
  const file = await response.blob();
  if (file.size <= 16 * 1024 * 1024) files.set(reply, file);
  return { file, warnings: reply.warnings };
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
  // Never carry a previous copy across companies, documents or recipients.
  const identity = typeof source === 'string' ? source : [source.document, source.to];
  return <Preview key={JSON.stringify([currentCompany(), identity])} source={source} db={db} />;
}

function Preview({ source, db }: { source: PdfAsk | string; db: DocumentsDb }) {
  const key = JSON.stringify(source);
  const revision = typeof source === 'string' ? null : db;
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ revision: DocumentsDb | null; key: string; file: Blob; warnings?: string[] }>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void preparePdfEngine().catch(() => {}); // PdfSheets retries and reports failures.
    setProblem('');
    const timer = setTimeout(async () => {
      try {
        const { file, warnings } = await load(source, db, signal);
        if (!signal.aborted) setResult({ revision, key, file, warnings });
      } catch (e) {
        if (!signal.aborted) setProblem(e instanceof Error ? e.message : 'PDF unavailable.');
      }
    }, result ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, revision, attempt]); // The key captures the complete request, including recipient and parts.
  if (problem) return <p role="alert">{problem} <button className="btn" onClick={() => retry(n => n + 1)}>Retry preview</button></p>;
  if (!result) return <p role="status">Preparing PDF preview…</p>;
  return <div className="relative">
    {(result.revision !== revision || result.key !== key) && <p role="status" className="absolute right-2 top-2 z-10 rounded bg-background px-2 py-1 text-xs shadow">Updating PDF preview…</p>}
    {result.warnings?.map((warning, i) => <p key={i} role="alert">{warning}</p>)}
    <PdfSheets file={result.file} />
  </div>;
}

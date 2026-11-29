// The page for one document (a budget, invoice, bill or bid package): its title block with a
// Print / PDF button, the bar with the way back, its status and the view switcher, the views, and
// the copy the browser's own Print prints.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Printer } from 'lucide-react';
import { Page, type PageRecord } from './Layout';
import { Segmented } from './DocLayout';
import { useStore } from '../store';
import type { DocumentModel } from '../core/documents/model';
// Part of the app's own script, not loaded later: a tab open across a deploy can't then lose it.
import { DocumentFrame, PrintCopy, printDocument } from './DocumentFrame';

export interface DocView<V extends string> {
  id: V;
  label: string;
}

/**
 * A document's page. The `document` view (when `views` has one) shows the document with
 * `documentOptions` above it, and Print / PDF (or Ctrl+P, or the browser's own Print) prints it
 * from any view; `children` are the other views. `docTitle` becomes the browser tab's title and the
 * file name browsers suggest for the PDF.
 */
export function DocPage<V extends string>({ crumb, title, docTitle, actions, record, back, status, views, view, onView, document: doc, documentOptions, dialogs, children }: {
  crumb: string;
  title: string;
  docTitle: string;
  actions?: ReactNode;
  record: PageRecord;
  back: { to: string; label: string };
  status?: ReactNode;
  views: DocView<V>[];
  view: V;
  onView: (v: V) => void;
  document: DocumentModel;
  documentOptions?: ReactNode;
  dialogs?: ReactNode;
  children?: ReactNode;
}) {
  const { db } = useStore();
  const tabTitle = `${docTitle} - ${db.companyName}`;
  useEffect(() => {
    const prev = document.title;
    document.title = tabTitle;
    return () => { document.title = prev; };
  }, [tabTitle]);
  const [printProblem, setPrintProblem] = useState('');
  const print = useRef(() => {});
  print.current = () => {
    setPrintProblem('');
    printDocument(doc, tabTitle).catch((e: Error) => setPrintProblem(e.message));
  };
  // Ctrl+P (⌘P) prints the document, not the app around it, as Print / PDF does.
  const printKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      print.current();
    }
  };
  useEffect(() => {
    window.addEventListener('keydown', printKey);
    return () => window.removeEventListener('keydown', printKey);
  }, []);
  return (
    <Page
      className="job-page"
      plain
      crumb={crumb}
      title={title}
      record={record}
      actions={
        <>
          <button type="button" className="btn" onClick={() => print.current()}><Printer size={14} /> Print / PDF</button>
          {actions}
        </>
      }
      bar={
        <div className="j-bar flex-wrap">
          <Link to={back.to} className="back-link"><ArrowLeft size={14} /> {back.label}</Link>
          {status}
          <span className="grow" />
          <Segmented label="View" options={views} value={view} onChange={onView} />
        </div>
      }
      after={
        <>
          {dialogs}
          <PrintCopy model={doc} />
        </>
      }
    >
      {printProblem && <p role="alert" className="mb-3 text-sm text-destructive">{printProblem}</p>}
      {children}
      {view === 'document' && (
        <div className="isolate">
          {documentOptions}
          <DocumentFrame model={doc} title={docTitle} onKeyDown={printKey} />
        </div>
      )}
    </Page>
  );
}

/** What a document's page shows when there's no such document (deleted, or a wrong link). */
export function DocNotFound({ noun, list, listLabel }: { noun: string; list: string; listLabel: string }) {
  return (
    <Page title={`${noun} not found`} plain>
      <p className="muted">{`This ${noun.toLowerCase()} doesn't exist. It may have been deleted. `}<Link to={list} className="text-primary hover:underline">{`See all ${listLabel}`}</Link></p>
    </Page>
  );
}

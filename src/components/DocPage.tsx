// The page for one document (a budget, invoice, bill or bid package): its title block with a
// Print / PDF button, the bar with the way back, its status and the view switcher, the views, and
// the printable copy of the document.
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ArrowLeft, Printer } from 'lucide-react';
import { Page, type PageRecord } from './Layout';
import { Segmented } from './DocLayout';
import { useStore } from '../store';
import { DocumentView } from './DocumentView';
import type { DocumentModel } from '../core/documents/model';

export interface DocView<V extends string> {
  id: V;
  label: string;
}

/**
 * A document's page. The `document` view (when `views` has one) shows the document with
 * `documentOptions` above it, and Print / PDF prints it; `children` are the other views. `docTitle` becomes the browser
 * tab's title, which is also the file name browsers suggest for the PDF.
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
  useEffect(() => {
    const prev = document.title;
    document.title = `${docTitle} - ${db.companyName}`;
    return () => { document.title = prev; };
  }, [docTitle, db.companyName]);
  return (
    <Page
      className="job-page"
      plain
      crumb={crumb}
      title={title}
      record={record}
      actions={
        <>
          <button type="button" className="btn" onClick={() => window.print()}><Printer size={14} /> Print / PDF</button>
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
          {createPortal(<div className="print-only"><DocumentView doc={doc} /></div>, document.body)}
        </>
      }
    >
      {children}
      {view === 'document' && (
        <>
          {documentOptions}
          <div className="bt-doc-col"><DocumentView doc={doc} /></div>
        </>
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

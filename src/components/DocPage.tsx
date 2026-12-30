import {PageChat, PageEvidence} from './PageEvidence';
import {documentView} from '../documents/view';
// The page for one document (a budget, invoice, bill or bid package): its title block, the bar
// with the way back, its status and the view switcher, the views, and the copy the browser's own
// Print prints. Its Download PDF button is the Documents plugin's (`recordActions`), which prints
// through usePrintDocument().
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FinancialHeader } from './FinancialHeader';
import { PageView } from './Page';
import { Page, PageHeader, type PageRecord } from './Layout';
import { RecordReturn } from '../navigation';
import { Segmented } from './DocLayout';
import { useStore } from '../store';
import { useSlot } from '../plugins/registry';
import type { DocumentModel } from '../core/documents/model';
// Part of the app's own script, not loaded later: a tab open across a deploy can't then lose it.
import { DocumentFrame, PrintCopy, printDocument, SCREEN } from './DocumentFrame';
import type { Bundle } from '../documents/render';
import { useDocumentBundle } from './useDocumentBundle';
import { problemText } from '../core/documents/problem';

export const AgreementAttached = createContext(false);

const PrintContext = createContext<(() => void) | undefined>(undefined);
/**
 * Prints the document of the page this is drawn on, as Ctrl+P there does; undefined anywhere else.
 * If it can't print, the page says why.
 */
export const usePrintDocument = () => useContext(PrintContext);

/** The document a page shows, the title it prints under, its active view, and the bundle it's drawn with (undefined while loading). */
export interface DocumentOnPage {
  model: DocumentModel;
  title: string;
  view: string;
  openDocument: () => void;
  bundle?: Bundle;
}
const DocumentContext = createContext<DocumentOnPage | undefined>(undefined);
/** The document of the page this is drawn on; undefined anywhere else. */
export const useDocumentOnPage = () => useContext(DocumentContext);

export interface DocView<V extends string> {
  id: V;
  label: string;
}

/**
 * A document's page. The `document` view (when `views` has one) shows the document with
 * `documentOptions` above it, and usePrintDocument() (or Ctrl+P, or the browser's own Print) prints
 * it from any view; `children` are the other views. `docTitle` becomes the browser tab's title and the
 * file name browsers suggest for the PDF.
 */
export function DocPage<V extends string>({ context, crumb, title, docTitle, actions, onShare, signatureControls, more, summary, record, back, status, views, view, onView, document: doc, documentOptions, dialogs, children }: {
  context?: ReactNode;
  crumb: ReactNode;
  title: string;
  docTitle: string;
  actions?: ReactNode;
  onShare?: import('../plugins/sdk').PacketActions['onShare'];
  signatureControls?: import('../plugins/sdk').PacketActions['signatureControls'];
  more?: ReactNode;
  summary?: ReactNode;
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
  const chat=useContext(PageChat);
  const tabTitle = `${docTitle} - ${db.companyName}`;
  useEffect(() => {
    const prev = document.title;
    document.title = tabTitle;
    return () => { document.title = prev; };
  }, [tabTitle]);
  const [printProblem, setPrintProblem] = useState('');
  // The company's document templates, or Standard (with the reason, when its own can't be drawn).
  const look = useDocumentBundle();
  const print = useRef(() => {});
  print.current = () => {
    setPrintProblem('');
    if (!look.bundle) return setPrintProblem("The document templates are still loading. Try again in a moment.");
    printDocument(doc, tabTitle, look.bundle).catch((e: Error) => setPrintProblem(e.message));
  };
  // Ctrl+P (⌘P) prints the document, not the app around it.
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
  const [printNow] = useState(() => () => print.current());
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const [openDocument] = useState(() => () => onViewRef.current('document' as V));
  const onPage = useMemo<DocumentOnPage>(
    () => ({ model: doc, title: tabTitle, view, openDocument, bundle: look.bundle }),
    [doc, tabTitle, view, openDocument, look.bundle],
  );
  const workspaces = useSlot('documentWorkspace');
  const Workspace = workspaces[0]?.component;
  const paper = look.bundle ? <DocumentFrame model={doc} title={docTitle} bundle={look.bundle} onKeyDown={printKey} /> : null;
  const compact = ['budgets', 'invoices', 'bills'].includes(record.collection);
  const inWorkspace = view === 'document' && !!Workspace;
  return (
    <PrintContext.Provider value={printNow}>
    <DocumentContext.Provider value={onPage}>
    <PageView
      context={context}
      className="job-page"
      plain
      header={compact
        ? <FinancialHeader crumb={crumb} title={title} record={record} status={status} actions={actions} more={more} />
        : <PageHeader crumb={crumb} title={title} record={record} actions={actions} />}
      bar={
        <div className="j-bar flex-wrap">
          <RecordReturn parent={back} />
          {!compact && <>{!inWorkspace && status}<span className="grow" /></>}
          <Segmented label="View" options={views} value={view} onChange={onView} />
          {compact && view !== 'document' && summary}
        </div>
      }
      after={
        <>
          {dialogs}
          <PrintCopy model={doc} bundle={look.bundle ?? SCREEN} />
        </>
      }
    >
      {chat?.open && <DocumentEvidence recordId={record.id} doc={doc} view={view} label={docTitle}/>}
      {printProblem && <p role="alert" className="mb-3 text-sm text-destructive">{printProblem}</p>}
      {look.problems.length > 0 && (
        <div role="alert" className="mb-3 rounded-md border border-[var(--warning)] p-3 text-sm">
          {`Your document templates${look.version ? ` (version ${look.version.number})` : ''} can't be used, so documents use Standard until they're fixed: ${problemText(look.problems[0])}`}
          {look.problems.length > 1 && ` And ${look.problems.length - 1} more.`}{' '}
          <Link to="/settings?section=document-templates" className="text-primary hover:underline">Document templates</Link>
        </div>
      )}
      {children}
      {view === 'document' && (
        Workspace ? (
          <Workspace signatureControls={signatureControls} onShare={onShare} status={compact ? undefined : status} collection={record.collection} id={record.id} documentOptions={documentOptions} paper={paper} />
        ) : (
          <div className="isolate">
            {documentOptions}
            {paper}
          </div>
        )
      )}
    </PageView>
    </DocumentContext.Provider>
    </PrintContext.Provider>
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

function DocumentEvidence({doc,view,label,recordId}:{recordId:string;doc:DocumentModel;view:string;label:string}) {
  const {body,meta,parties,totals,notes,stamp,title}=documentView(doc);
  const lines=body && 'table' in body ? body.table?.sections.flatMap(section=>section.rows) : undefined;
  return <PageEvidence label={'Surface · '+label} scope={{view,recordId,kind:doc.kind,coverage:'Current document',columns:body && 'table' in body?body.table?.columns:undefined}}
    rows={[{title,stamp,meta,parties,totals,notes},...(lines??[body])]}/>;
}

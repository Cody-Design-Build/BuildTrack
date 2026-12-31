import { ContractDetails } from './ContractDetails';
import { budgetSeries, nextNumber } from '../../core/money-in/numbering';
import { JobRecordHeader } from '../../components/JobNavigation';
import { SignatureRequest } from './SignatureRequest';
import { Switch } from '@/components/ui/switch';
import { useContext, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, Copy, FolderPlus, Lock, Plus, Trash2, Upload } from 'lucide-react';
import { StatusMenu } from '../../components/StatusMenu';
import { budgetDocument, includesAcceptance } from '../../core/documents/budget';
import { Segmented, useRememberedChoice } from '../../components/DocLayout';
import { AgreementAttached, DocNotFound, DocPage } from '../../components/DocPage';
import { Breadcrumb, useJobRecordCrumb } from '../../navigation';
import { jobHref } from '../../urls';
import { RecordSections } from '../../components/RecordSections';
import { ApproveDialog, BudgetHistory, SignedCopyCard, SignedCopyViewer } from './BudgetSigning';
import { Modal } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { NumCell, TextCell } from '../../components/Cells';
import { downloadCsv } from '../../lib/downloads';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { compareVendorsByStanding, isDoNotUseVendor, isPreferredVendor } from '../../contacts';
import { money, uid, pct } from '../../model';
import { BUDGET_STATUSES, COST_TYPES, DEFAULT_DISPLAY, type Budget, type BudgetDisplay, type BudgetDetailLevel, type BudgetLine, type BudgetStatus, type CostType } from '../../core/money-in/types';
import { BUDGET_STATUS_COLOR, NEXT_STATUSES, budgetDisplayName, budgetLabel, deleteBudget, editBudget, isEditable, setBudgetStatus, whyNotBudgetStatus } from '../../core/money-in/budgets';
import { moneyRule } from '../../core/money-in/rules';
import { scheduleProblem } from '../../core/money-in/schedule';
import { NewBudgetDialog } from './Budgets';
import { PaymentScheduleCard } from './PaymentSchedule';
import { ShareLinkDialog } from '../../components/ShareLinkDialog';
import { FONTS, SCREEN } from '../../components/DocumentFrame';
import { useDocumentBundle } from '../../components/useDocumentBundle';
import { renderDocument } from '../../documents/render';

const CONFIRM: Partial<Record<BudgetStatus, string>> = {
  Sent: 'Sending locks this budget so it matches what the customer sees. To change it later, clone it and send the copy. Mark it as sent?',
  Void: 'Voiding takes this budget out of the contract for good. It stays on record but can never be used again. Void it?',
};

type View = 'lines' | 'document' | 'signed';
const VIEWS: { id: View; label: string }[] = [
  { id: 'lines', label: 'Lines' },
  { id: 'document', label: 'Document' },
  { id: 'signed', label: 'Signed copy' },
];
const STATUS_HINT: Record<BudgetStatus, string> = {
  Draft: 'Marking it sent locks it, so it always matches what the customer saw.',
  Sent: "A sent budget can't go back to draft. Clone it to make changes.",
  Approved: 'A signed budget can only be voided. Clone it to make changes.',
  Declined: 'Declined is final. Clone it to reuse the lines.',
  Void: 'Void is final. Clone it to reuse the lines.',
};
const ALLOWANCE_HINT = 'An allowance: its price is a budget the customer may spend (e.g. tile or fixtures still to choose), not a fixed price';
const pricing = [
  { id: 'lines', label: 'Line items' },
  { id: 'groups', label: 'Groups' },
  { id: 'total', label: 'Total only' },
] satisfies { id: BudgetDetailLevel; label: string }[];

function BudgetDisplayOptions({ budget, change, clone }: {
  budget: Budget; change: (patch: Partial<BudgetDisplay>) => void; clone: () => void;
}) {
  const agreement = useContext(AgreementAttached);
  const display = budget.display ?? DEFAULT_DISPLAY;
  const proposal = budget.kind === 'Proposal';
  const showQty = display.detail !== 'groups';
  const signatures = includesAcceptance(budget);
  if (!isEditable(budget)) {
    return (
      <div className="grid gap-3 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 [&_dt]:text-muted-foreground [&_dd]:text-right">
          <dt>Pricing</dt><dd>{pricing.find(p => p.id === display.detail)?.label}</dd>
          {showQty && <><dt>Quantities</dt><dd>{display.quantities ? 'Shown' : 'Hidden'}</dd></>}
          <dt>Signatures</dt><dd>{agreement ? 'Agreement only' : signatures ? 'On document' : 'None'}</dd>
        </dl>
        {proposal && agreement && budget.contract && <ContractDetails budget={budget}/>}
        <div className="flex items-center justify-between border-t pt-2">
          <LockedBadge />
          <button type="button" className="btn btn-sm" onClick={clone}><Copy size={14} /> Clone to edit</button>
        </div>
      </div>
    );
  }
  return (
    <div className="grid gap-3 text-sm">
      <div className="grid gap-1.5 [&_button]:flex-1 [&_button]:whitespace-nowrap [&_button]:px-1.5 [&_button]:text-xs">
        <span className="text-xs font-medium text-muted-foreground">Pricing</span>
        <Segmented label="Pricing" options={pricing} value={display.detail} onChange={detail => change({ detail })} />
      </div>
      {showQty && <label className="flex cursor-pointer items-center justify-between">
        Show quantities
        <Switch aria-label="Show quantities" checked={display.quantities} onCheckedChange={quantities => change({ quantities })} />
      </label>}
      {(proposal && agreement
        ? <ContractDetails budget={budget}/>
        : <label className="flex cursor-pointer items-center justify-between">
            Signature lines
            <Switch aria-label="Signature lines" checked={signatures} onCheckedChange={proposalSignatures => change({ proposalSignatures })} />
          </label>)}
    </div>
  );
}

function LockedBadge() {
  return <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-800 dark:text-amber-300"><Lock size={12} /> Locked</span>;
}

export default function BudgetDetail() {
  const { id = '' } = useParams();
  const { db, update } = useStore();
  const L = useLookups();
  const nav = useNavigate();
  const [copyId, setCopyId] = useState<string>();
  const [newGroup, setNewGroup] = useState(false);
  const [groupName, setGroupName] = useState('');
  // Lines or Document is remembered between budgets; Signed copy is a one-off visit
  const [chosenView, setView] = useRememberedChoice<View>('buildtrack-budget-view', ['lines', 'document', 'signed'], 'lines', (v) => v === 'lines' || v === 'document');
  const [detailsId, setDetailsId] = useState<string>();
  const [approving, setApproving] = useState(false);
  const [sharing, setSharing] = useState<{ pages?: () => import('../../share/types').SharePageItem[] | Promise<import('../../share/types').SharePageItem[]> }>();
  const look = useDocumentBundle();

  const budget = db.budgets.find((b) => b.id === id);
  const crumbItems = useJobRecordCrumb(budget?.jobId ?? '', budget ? budgetDisplayName(budget) : 'Budget');
  if (!budget) return <DocNotFound noun="Budget" list="/proposals" listLabel="proposals & change orders" />;
  const job = L.job.get(budget.jobId);
  const section = budget.kind === 'Proposal' ? 'estimating' : 'change-orders';
  const sectionLabel = budget.kind === 'Proposal' ? 'Proposals' : 'Change orders';
  const party = L.party.get(budget.partyId);
  const shareable = budget.status === 'Sent' || budget.status === 'Approved';
  const lines = db.budgetLines.filter((l) => l.budgetId === id);
  const editable = isEditable(budget);
  const groups = [...new Set(lines.map((l) => l.group))];
  const rule = moneyRule(budget);
  const t = rule.totals(lines);
  const view: View = chosenView === 'signed' && !budget.signedCopy ? 'lines' : chosenView;
  const codeName = (cid: string) => {
    const c = db.costCodes.find((x) => x.id === cid);
    return c ? `${c.number} ${c.name}` : '';
  };
  const isTrade = (types: string[]) => types.some((x) => ['Vendor', 'Subcontractor', 'Supplier'].includes(x));
  const vendors = [...db.accounts].sort(
    (a, b) => Number(isTrade(b.types)) - Number(isTrade(a.types)) || compareVendorsByStanding(a, b),
  );
  const recipients = [...new Set((L.linksByJob.get(budget.jobId) ?? []).map((l) => l.partyId))].map((pid) => L.party.get(pid)).filter((p) => !!p);

  const edit = (fn: Parameters<typeof editBudget>[2]) => update((d) => editBudget(d, id, fn));
  const setField = (p: Partial<Budget>) => edit(() => ({ budget: p }));
  const patch = (lineId: string, p: Partial<BudgetLine>) => edit((_, ls) => ({ lines: ls.map((l) => (l.id === lineId ? { ...l, ...p } : l)) }));
  const remove = (lineId: string) => edit((_, ls) => ({ lines: ls.filter((l) => l.id !== lineId) }));
  const add = (group: string) => {
    const lineId = uid('bl');
    // a new line's cost code follows its group when one matches, e.g. group "Plumbing" → "09 Plumbing"
    const code = db.costCodes.find((c) => c.name.toLowerCase() === group.toLowerCase())
      ?? db.costCodes.find((c) => c.id === lines.filter((l) => l.group === group).pop()?.costCodeId)
      ?? db.costCodes.find((c) => c.name === 'General');
    edit((_, ls) => {
      const line: BudgetLine = { id: lineId, budgetId: id, group, costCodeId: code?.id ?? '', name: 'New item', description: '', costType: 'Materials', quantity: 1, unit: 'ea', unitCost: 0, markup: 20, vendorId: '' };
      const lastInGroup = ls.map((l) => l.group).lastIndexOf(group);
      return { lines: lastInGroup < 0 ? [...ls, line] : [...ls.slice(0, lastInGroup + 1), line, ...ls.slice(lastInGroup + 1)] };
    });
  };
  const renameGroup = (from: string, to: string) => {
    const name = to.trim();
    if (name) edit((_, ls) => ({ lines: ls.map((l) => (l.group === from ? { ...l, group: name } : l)) }));
  };
  const move = (to: BudgetStatus) => {
    const why = whyNotBudgetStatus(db, id, to);
    if (why) return window.alert(why);
    if (to === 'Approved') return setApproving(true);
    const q = CONFIRM[to];
    if (q && !window.confirm(q)) return;
    update((d) => setBudgetStatus(d, id, to));
  };
  const del = () => {
    if (!window.confirm(`Delete ${budgetDisplayName(budget)}? This draft and its lines will be removed.`)) return;
    update((d) => deleteBudget(d, id));
    nav(jobHref(budget.jobId, section), { replace: true });
  };
  return (
    <DocPage
      context={job && <JobRecordHeader job={job} section={section} record={budgetLabel(budget)} />}
      crumb={job ? null : <Breadcrumb items={[...crumbItems.slice(0, -1), { label: sectionLabel, to: jobHref(budget.jobId, section) }]} />}
      title={budgetDisplayName(budget)}
      docTitle={budget.title.trim() ? `${budget.title.trim()} (${budget.number})` : budgetLabel(budget)}
      record={{ collection: 'budgets', id: budget.id }}
      signatureControls={packet => <SignatureRequest key={budget.id} budget={budget} packet={packet} review={() => setApproving(true)} />}
      onShare={shareable || budget.status === 'Draft' ? pages => setSharing({ pages }) : undefined}
      actions={
        <>
          <StatusMenu value={budget.status} statuses={BUDGET_STATUSES} allowed={NEXT_STATUSES[budget.status]} colors={BUDGET_STATUS_COLOR} onSelect={move} hint={STATUS_HINT[budget.status]} />
          <button type="button" className="btn" onClick={() => setDetailsId(budget.id)}>Details</button>
        </>
      }
      more={<>
          <button type="button" className="btn" onClick={() => setCopyId(budget.id)}><Copy size={14} /> Clone</button>
            <button
              type="button"
              className="btn"
              title="Export to spreadsheet"
              aria-label="Export"
              onClick={() =>
                downloadCsv(`${job?.name ?? 'Job'} ${budgetLabel(budget)}.csv`, [
                  ['Group', 'Cost code', 'Item', 'Description', 'Type', 'Vendor', 'Qty', 'Unit', 'Unit cost', 'Markup %', 'Cost', 'Price'],
                  ...lines.map((l) => [l.group, codeName(l.costCodeId), l.name, l.description, l.costType, L.account.get(l.vendorId)?.name ?? '', String(l.quantity), l.unit, String(l.unitCost), String(l.markup), rule.lineCost(l).toFixed(2), rule.linePrice(l).toFixed(2)]),
                ])
              }
            >
              <Upload size={14} /> Export CSV
            </button>
          {editable && <button type="button" className="btn" onClick={del}><Trash2 size={14} /> Delete</button>}
      </>}
      summary={<>
            {editable && (
              <>
                <button type="button" className="btn" onClick={() => add(groups[groups.length - 1] ?? 'General')}><Plus size={14} /> Item</button>
                <button type="button" className="btn" onClick={() => { setGroupName(''); setNewGroup(true); }}><FolderPlus size={14} /> Group</button>
              </>
            )}
            <span className="grow" />
            <span className="text-sm text-muted-foreground">
              Cost <b className="text-foreground tabular-nums">{money(t.cost)}</b>
              <span className="mx-2">·</span>Price <b className="text-foreground tabular-nums">{money(t.price)}</b>
              <span className="mx-2">·</span>Margin <b className="text-foreground tabular-nums">{pct(t.margin)}</b>
            </span>
      </>}
      back={{ to: jobHref(budget.jobId, section), label: `Job ${sectionLabel.toLowerCase()}` }}
      status={
        <>
          {budget.title.trim() && <span className="text-xs text-muted-foreground tabular-nums">{budget.kind} #{budget.number}</span>}
          {!editable && <LockedBadge />}
          {!editable && scheduleProblem(db, budget) && (
            <button type="button" className="inline-flex items-center gap-1.5 text-xs text-destructive hover:underline" title={scheduleProblem(db, budget)} onClick={() => setDetailsId(budget.id)}>
              <AlertTriangle size={12} /> Payment schedule has a problem · see Details
            </button>
          )}
        </>
      }
      views={VIEWS.filter((v) => v.id !== 'signed' || budget.signedCopy)}
      view={view}
      onView={setView}
      document={budgetDocument(db, budget)}
      documentOptions={
        <BudgetDisplayOptions budget={budget} clone={() => setCopyId(budget.id)}
          change={patch => edit(current => ({ budget: { display: { ...(current.display ?? DEFAULT_DISPLAY), ...patch } } }))} />
      }
      dialogs={
        <>
          {copyId === budget.id && <NewBudgetDialog copy={budget} kind={budget.kind} onClose={() => setCopyId(undefined)} />}
          {approving && <ApproveDialog budget={budget} onClose={() => setApproving(false)} />}
          {sharing && (shareable || budget.status === 'Draft') && (
            <ShareLinkDialog
              draft={budget.status === 'Draft' ? {
                blocked: whyNotBudgetStatus(db, id, 'Sent'),
                markSent: () => update(d => setBudgetStatus(d, id, 'Sent')),
              } : undefined}
              targetKind="budget"
              targetId={budget.id}
              jobId={budget.jobId}
              title={budgetDisplayName(budget)}
              recipientName={party?.name ?? ''}
              recipientEmail={party?.person?.email ?? party?.account?.email ?? ''}
              buildPayload={async () => ({
                companyName: db.companyName,
                companyLicense: db.companyLicense || undefined,
                jobName: job?.name ?? '',
                documentKind: budget.kind,
                documentNumber: budget.number,
                budgetId: budget.id,
                pages: await sharing.pages?.() ?? [
                  {
                    title: budgetDisplayName(budget),
                    html: renderDocument(budgetDocument(db, budget), look.bundle ?? SCREEN, FONTS),
                  },
                ],
              })}
              onClose={() => setSharing(undefined)}
            />
          )}
          {newGroup && (
            <Modal title="New Group" onClose={() => setNewGroup(false)}>
              <Field label="Group name (e.g. Framing, Electrical)">
                <input value={groupName} onChange={(e) => setGroupName(e.target.value)} autoFocus />
              </Field>
              <div className="row-end">
                <button type="button" className="btn" onClick={() => setNewGroup(false)}>Cancel</button>
                <button type="button" className="btn primary" disabled={!groupName.trim()} onClick={() => { add(groupName.trim()); setNewGroup(false); }}>Add group</button>
              </div>
            </Modal>
          )}
        </>
      }
    >
      {view !== 'document' && budget.signatureRequest && <SignatureRequest key={budget.id} budget={budget} review={() => setApproving(true)} />}
      {view === 'lines' && (
        <div className="b-wrap">


        {lines.length === 0 ? (
          <div className="card b-empty">
            <p>{editable ? 'No lines yet. Add the labor, materials and subcontractors for this scope. Lines can be negative, e.g. a credit for a fee already paid.' : 'This budget has no lines.'}</p>
            {editable && <button type="button" className="btn primary" onClick={() => add('General')}><Plus size={14} /> Add first item</button>}
          </div>
        ) : (
          <div className="table-wrap b-table-wrap">
            <table className="grid-table b-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Cost code</th>
                  <th>Type</th>
                  <th>Vendor</th>
                  <th className="num">Qty</th>
                  <th>Unit</th>
                  <th className="num">Unit cost</th>
                  <th className="num">Markup %</th>
                  <th className="num">Cost</th>
                  <th className="num">Price</th>
                  <th className="center" title={ALLOWANCE_HINT}>Allowance</th>
                  {editable && <th aria-label="Remove" />}
                </tr>
              </thead>
              {groups.map((g) => {
                const gl = lines.filter((l) => l.group === g);
                const gt = rule.totals(gl);
                return (
                  <tbody key={g}>
                    <tr className="b-group">
                      <td colSpan={8}>
                        {editable ? <TextCell value={g} label="Group name" className="bold" onSave={(v) => renameGroup(g, v)} /> : <span className="bold">{g}</span>}
                      </td>
                      <td className="num">{money(gt.cost)}</td>
                      <td className="num">{money(gt.price)}</td>
                      <td />
                      {editable && (
                        <td className="center">
                          <button type="button" className="icon-btn" title={`Add item to ${g}`} aria-label={`Add item to ${g}`} onClick={() => add(g)}><Plus size={14} /></button>
                        </td>
                      )}
                    </tr>
                    {gl.map((l) =>
                      editable ? (
                        <tr key={l.id}>
                          <td className="min-w-[220px]">
                            <TextCell value={l.name} label="Item name" onSave={(v) => patch(l.id, { name: v })} />
                            <TextCell value={l.description} label="Description" placeholder="Add a description for the customer" className="bt-desc" onSave={(v) => patch(l.id, { description: v })} />
                          </td>
                          <td>
                            <select className="b-input" value={l.costCodeId} aria-label="Cost code" onChange={(e) => patch(l.id, { costCodeId: e.target.value })}>
                              {!l.costCodeId && <option value="">—</option>}
                              {db.costCodes.map((c) => <option key={c.id} value={c.id}>{c.number} {c.name}</option>)}
                            </select>
                          </td>
                          <td>
                            <select className="b-input" value={l.costType} aria-label="Cost type" onChange={(e) => patch(l.id, { costType: e.target.value as CostType })}>
                              {COST_TYPES.map((c) => <option key={c}>{c}</option>)}
                            </select>
                          </td>
                          <td>
                            <select className="b-input" value={l.vendorId} aria-label="Vendor" onChange={(e) => patch(l.id, { vendorId: e.target.value })}>
                              <option value="">—</option>
                              {vendors
                                .filter((v) => !isDoNotUseVendor(v) || v.id === l.vendorId)
                                .map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.name}{isPreferredVendor(v) ? ' ★' : isDoNotUseVendor(v) ? ' (Do Not Use)' : ''}
                                  </option>
                                ))}
                            </select>
                          </td>
                          <td className="num"><NumCell value={l.quantity} label="Quantity" width={60} onSave={(n) => patch(l.id, { quantity: n })} /></td>
                          <td><TextCell value={l.unit} label="Unit" className="b-unit" onSave={(v) => patch(l.id, { unit: v })} /></td>
                          <td className="num"><NumCell value={l.unitCost} label="Unit cost" onSave={(n) => patch(l.id, { unitCost: n })} /></td>
                          <td className="num"><NumCell value={l.markup} label="Markup percent" width={56} onSave={(n) => patch(l.id, { markup: n })} /></td>
                          <td className="num">{money(rule.lineCost(l))}</td>
                          <td className="num bold">{money(rule.linePrice(l))}</td>
                          <td className="center"><input type="checkbox" aria-label="Allowance" title={ALLOWANCE_HINT} checked={l.allowance ?? false} onChange={(e) => patch(l.id, { allowance: e.target.checked })} /></td>
                          <td className="center">
                            <button type="button" className="icon-btn" title="Remove item" aria-label="Remove item" onClick={() => remove(l.id)}><Trash2 size={14} /></button>
                          </td>
                        </tr>
                      ) : (
                        <tr key={l.id}>
                          <td className="whitespace-normal">{l.name}{l.description && <div className="muted small-text whitespace-pre-line">{l.description}</div>}</td>
                          <td className="whitespace-normal">{codeName(l.costCodeId)}</td>
                          <td>{l.costType}</td>
                          <td className="whitespace-normal">{L.account.get(l.vendorId)?.name ?? ''}</td>
                          <td className="num">{l.quantity}</td>
                          <td>{l.unit}</td>
                          <td className="num">{money(l.unitCost, true)}</td>
                          <td className="num">{l.markup}%</td>
                          <td className="num">{money(rule.lineCost(l))}</td>
                          <td className="num bold">{money(rule.linePrice(l))}</td>
                          <td className="center"><input type="checkbox" aria-label="Allowance" title={ALLOWANCE_HINT} checked={l.allowance ?? false} disabled /></td>
                        </tr>
                      ),
                    )}
                  </tbody>
                );
              })}
              <tfoot>
                <tr className="b-total">
                  <td colSpan={8}>{budget.kind} total</td>
                  <td className="num">{money(t.cost)}</td>
                  <td className="num">{money(t.price)}</td>
                  <td />
                  {editable && <td />}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        </div>
      )}

      {detailsId === budget.id && (
        <Modal presentation="sheet" wide title={`${budget.kind} details`} onClose={() => setDetailsId(undefined)}>
          <div className="min-w-0">
            <section className="card mb-4">
              <div className="card-body grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <div className="flex flex-wrap items-center gap-2 text-sm sm:col-span-2">
                  <span>Number <strong>{budget.number}</strong></span>
                  {editable && budget.status === 'Draft' && (
                    <button type="button" className="btn btn-sm" onClick={() => {
                      const number = nextNumber(db, budgetSeries(budget.kind));
                      if (!window.confirm('Change ' + budget.number + ' to ' + number + '?')) return;
                      update(d => editBudget(d, id, () => ({ budget: { number } })));
                    }}>Use {nextNumber(db, budgetSeries(budget.kind))}</button>
                  )}
                </div>
                <Field label="Title">
                  {editable
                    ? <TextCell value={budget.title} label="Title" placeholder={budget.kind === 'Proposal' ? 'e.g. Kitchen remodel — Option A' : 'e.g. Add pantry cabinets'} onSave={(v) => setField({ title: v })} />
                    : <div className="py-1.5">{budget.title || <span className="muted">Untitled</span>}</div>}
                </Field>
                <Field label="Prepared for">
                  {editable ? (
                    <select className="b-input" value={budget.partyId} onChange={(e) => setField({ partyId: e.target.value })}>
                      <option value="">—</option>
                      {recipients.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  ) : (
                    <div className="py-1.5">{L.party.get(budget.partyId)?.name ?? <span className="muted">—</span>}</div>
                  )}
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Notes on the document">
                    {editable ? (
                      <NotesBox value={budget.notes} onSave={(v) => setField({ notes: v })} />
                    ) : (
                      <div className="whitespace-pre-wrap py-1.5">{budget.notes || <span className="muted">No notes</span>}</div>
                    )}
                  </Field>
                </div>
                {budget.clonedFromId && (() => {
                  const src = db.budgets.find((b) => b.id === budget.clonedFromId);
                  return src ? <p className="text-sm text-muted-foreground sm:col-span-2">Cloned from <Link to={`/budgets/${src.id}`} className="text-primary hover:underline">{budgetLabel(src)}</Link></p> : null;
                })()}
              </div>
            </section>

            <PaymentScheduleCard budget={budget} />
            <SignedCopyCard budget={budget} onView={() => { setDetailsId(undefined); setView('signed'); }} />

            <BudgetHistory budget={budget} />
            <RecordSections collection="budgets" id={budget.id} />
          </div>
        </Modal>
      )}

      {view === 'signed' && budget.signedCopy && <SignedCopyViewer file={budget.signedCopy} />}
    </DocPage>
  );
}

function NotesBox({ value, onSave }: { value: string; onSave: (s: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <textarea
      className="b-input min-h-16 w-full"
      aria-label="Notes on the document"
      placeholder="Scope notes, exclusions or terms shown on the document"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onSave(text)}
    />
  );
}

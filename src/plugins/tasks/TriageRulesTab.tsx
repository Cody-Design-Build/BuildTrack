// Mail mute, allowlist, and auto-link rules manager sub-tab for Desktop Email Triage (/email).
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Cloud, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Empty } from '../../components/Detail';
import {
  desktop,
  type LocalMailRule,
  type MailLinkCollection,
  type MailRuleAction,
  type MailRuleMatchType,
} from '../../desktop';
import { triggerMailStateSync, useMailStateSyncStatus } from '../../mail-state-cloud';
import { fmtDate, plural } from '../../model';
import { useStoreOf } from '../../store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { dispatchTriageChanged, parseAutoLinkTarget, resolveLinkMeta } from './triage-helpers';
import type { TasksDb } from './types';

const MATCH_TYPE_LABELS: Record<MailRuleMatchType, string> = {
  sender_email: 'Sender email',
  sender_domain: 'Sender domain',
  subject_contains: 'Subject contains',
  list_unsubscribe: 'Mailing list / bulk',
};

const AUTO_LINK_MATCH_TYPE_LABELS: Record<Exclude<MailRuleMatchType, 'list_unsubscribe'>, string> = {
  sender_email: 'Person email (to & from)',
  sender_domain: 'Domain (to & from)',
  subject_contains: 'Subject contains',
};

const AUTO_LINK_MATCH_TYPES: readonly Exclude<MailRuleMatchType, 'list_unsubscribe'>[] = [
  'sender_email',
  'sender_domain',
  'subject_contains',
];

const IGNORE_PLACEHOLDERS: Record<MailRuleMatchType, string> = {
  sender_email: 'newsletter@example.com',
  sender_domain: 'marketing.example.com',
  subject_contains: 'Weekly Digest',
  list_unsubscribe: '* (matches all newsletters & bulk mail)',
};

const KEEP_PLACEHOLDERS: Record<MailRuleMatchType, string> = {
  sender_email: 'notifications@vendor.com',
  sender_domain: 'vendorportal.com',
  subject_contains: 'Invoice',
  list_unsubscribe: '* (allow all mailing lists)',
};

const AUTO_LINK_PLACEHOLDERS: Record<MailRuleMatchType, string> = {
  sender_email: 'richard@example.com',
  sender_domain: 'clientdomain.com',
  subject_contains: '538 Natoma',
  list_unsubscribe: '*',
};

function isNewsletterAutoMuteRule(rule: LocalMailRule): boolean {
  const val = rule.matchValue.trim();
  return (
    rule.action === 'ignore' &&
    rule.matchType === 'list_unsubscribe' &&
    (val === '*' || val === '')
  );
}

function matchTypeLabel(rule: LocalMailRule): string {
  if (rule.action === 'auto_link' && rule.matchType !== 'list_unsubscribe') {
    return AUTO_LINK_MATCH_TYPE_LABELS[rule.matchType];
  }
  return MATCH_TYPE_LABELS[rule.matchType] ?? rule.matchType;
}

function actionCell(rule: LocalMailRule, db: TasksDb) {
  if (rule.action === 'keep') {
    return (
      <Badge variant="default" className="font-normal">
        Always allow
      </Badge>
    );
  }
  if (rule.action === 'ignore') {
    return (
      <Badge variant="secondary" className="font-normal">
        Muted
      </Badge>
    );
  }
  const target = parseAutoLinkTarget(rule.target);
  const meta = target ? resolveLinkMeta(db, target.collection, target.recordId) : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant="outline" className="font-normal">
        Auto-link
      </Badge>
      {meta && (
        <>
          <span className="text-xs text-muted-foreground">→</span>
          {meta.href ? (
            <Link to={meta.href} className="text-xs font-medium text-primary hover:underline">
              {meta.label}
            </Link>
          ) : (
            <span className="text-xs text-foreground">{meta.label}</span>
          )}
        </>
      )}
    </div>
  );
}

export interface TriageRulesTabProps {
  rules: LocalMailRule[];
  loading: boolean;
  onChanged: () => Promise<void> | void;
}

export function TriageRulesTab({ rules, loading, onChanged }: TriageRulesTabProps) {
  const { db } = useStoreOf<TasksDb>();
  const mailStateSync = useMailStateSyncStatus();
  const [action, setAction] = useState<MailRuleAction>('ignore');
  const [matchType, setMatchType] = useState<MailRuleMatchType>('sender_domain');
  const [matchValue, setMatchValue] = useState('');
  const [targetKey, setTargetKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [togglingNewsletter, setTogglingNewsletter] = useState(false);
  const [crmAutoLinkEnabled, setCrmAutoLinkEnabled] = useState(true);
  const [togglingCrmAutoLink, setTogglingCrmAutoLink] = useState(false);
  const [scanningCrmAutoLink, setScanningCrmAutoLink] = useState(false);
  const [crmScanMessage, setCrmScanMessage] = useState<string | null>(null);
  const [crmScanError, setCrmScanError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultBanner, setResultBanner] = useState<string | null>(null);

  useEffect(() => {
    const bridge = desktop();
    if (!bridge?.getLocalSettings) return;
    let cancelled = false;
    void bridge
      .getLocalSettings()
      .then((settings) => {
        if (!cancelled && typeof settings?.crmAutoLinkEnabled === 'boolean') {
          setCrmAutoLinkEnabled(settings.crmAutoLinkEnabled);
        }
      })
      .catch(() => {
        /* keep default true on older companion builds */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const newsletterMuteRule = rules.find(isNewsletterAutoMuteRule);
  const newsletterMuteEnabled = Boolean(newsletterMuteRule);
  const placeholders =
    action === 'auto_link'
      ? AUTO_LINK_PLACEHOLDERS
      : action === 'keep'
        ? KEEP_PLACEHOLDERS
        : IGNORE_PLACEHOLDERS;

  const availableMatchTypes: readonly MailRuleMatchType[] =
    action === 'auto_link'
      ? AUTO_LINK_MATCH_TYPES
      : (Object.keys(MATCH_TYPE_LABELS) as MailRuleMatchType[]);

  const handleActionChange = (nextAction: MailRuleAction) => {
    setAction(nextAction);
    if (nextAction === 'auto_link' && matchType === 'list_unsubscribe') {
      setMatchType('sender_email');
    }
    setError(null);
  };

  const handleToggleCrmAutoLink = async (nextEnabled: boolean) => {
    const bridge = desktop();
    if (!bridge?.setLocalSettings || togglingCrmAutoLink) return;
    setTogglingCrmAutoLink(true);
    setCrmScanError(null);
    setCrmScanMessage(null);
    try {
      const updated = await bridge.setLocalSettings({ crmAutoLinkEnabled: nextEnabled });
      setCrmAutoLinkEnabled(updated.crmAutoLinkEnabled ?? nextEnabled);
      if (nextEnabled) {
        dispatchTriageChanged();
        await onChanged();
      }
    } catch (err) {
      setCrmScanError(
        err instanceof Error ? err.message : 'Failed to update automatic contact linking.',
      );
    } finally {
      setTogglingCrmAutoLink(false);
    }
  };

  const handleScanExistingEmails = async () => {
    const bridge = desktop();
    if (!bridge?.runCrmAutoLinkNow || scanningCrmAutoLink) return;
    setScanningCrmAutoLink(true);
    setCrmScanError(null);
    setCrmScanMessage(null);
    try {
      const res = await bridge.runCrmAutoLinkNow();
      if (res.linksAdded > 0) {
        setCrmScanMessage(
          `Linked ${plural(res.threadsLinked, 'thread')} (${plural(res.linksAdded, 'link')} added).`,
        );
        dispatchTriageChanged();
        await onChanged();
      } else {
        setCrmScanMessage('All matching threads are already linked.');
      }
    } catch (err) {
      setCrmScanError(err instanceof Error ? err.message : 'Failed to scan existing emails.');
    } finally {
      setScanningCrmAutoLink(false);
    }
  };

  const handleToggleNewsletterMute = async (nextEnabled: boolean) => {
    const bridge = desktop();
    if (!bridge || togglingNewsletter) return;
    setTogglingNewsletter(true);
    setError(null);
    setResultBanner(null);
    try {
      if (nextEnabled) {
        if (!newsletterMuteRule) {
          const res = await bridge.addMailRule({
            matchType: 'list_unsubscribe',
            matchValue: '*',
            action: 'ignore',
          });
          setResultBanner(
            `Auto-mute newsletters enabled — ${plural(res.threadsIgnored, 'thread')} ignored, ${plural(res.proposalsDismissed, 'proposal')} dismissed.`,
          );
        }
      } else {
        const matching = rules.filter(isNewsletterAutoMuteRule);
        for (const r of matching) {
          await bridge.deleteMailRule(r.id);
        }
        setResultBanner('Auto-mute newsletters disabled.');
      }
      dispatchTriageChanged();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update newsletter auto-mute.');
    } finally {
      setTogglingNewsletter(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const bridge = desktop();
    if (!bridge || submitting) return;
    const value = matchType === 'list_unsubscribe' ? matchValue.trim() || '*' : matchValue.trim();
    if (!value) {
      setError('Enter a match value for this rule.');
      return;
    }

    let target: { collection: MailLinkCollection; recordId: string } | undefined;
    if (action === 'auto_link') {
      const sep = targetKey.indexOf(':');
      const col = sep > 0 ? (targetKey.slice(0, sep) as MailLinkCollection) : '';
      const recordId = sep > 0 ? targetKey.slice(sep + 1) : '';
      if ((col !== 'jobs' && col !== 'projects') || !recordId) {
        setError('Choose a target job or project for this auto-link rule.');
        return;
      }
      target = { collection: col, recordId };
    }

    setSubmitting(true);
    setError(null);
    setResultBanner(null);
    try {
      const res = await bridge.addMailRule({
        matchType,
        matchValue: value,
        action,
        ...(target ? { target } : {}),
      });
      setMatchValue('');
      if (action === 'auto_link' && target) {
        const linked = res.threadsLinked ?? 0;
        const meta = resolveLinkMeta(db, target.collection, target.recordId);
        setResultBanner(
          `Auto-link rule added — ${plural(linked, 'thread')} linked to ${meta.label}.`,
        );
      } else if (action === 'keep') {
        const restored = res.threadsUnignored ?? 0;
        setResultBanner(
          restored > 0
            ? `Always-allow rule added — ${plural(restored, 'muted thread')} restored to your queue.`
            : 'Always-allow rule added — matching senders are protected from mute rules.',
        );
      } else {
        setResultBanner(
          `Mute rule added — ${plural(res.threadsIgnored, 'thread')} ignored, ${plural(res.proposalsDismissed, 'proposal')} dismissed.`,
        );
      }
      dispatchTriageChanged();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add mail rule.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    const bridge = desktop();
    if (!bridge || deletingId) return;
    setDeletingId(id);
    setError(null);
    setResultBanner(null);
    try {
      await bridge.deleteMailRule(id);
      dispatchTriageChanged();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete mail rule.');
    } finally {
      setDeletingId(null);
    }
  };

  const formatSyncTime = (iso: string | null): string => {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return '';
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };

  const syncPillText =
    mailStateSync.phase === 'syncing'
      ? 'Syncing across your computers…'
      : mailStateSync.phase === 'synced'
        ? `Synced across your computers${mailStateSync.lastSyncedAt ? ` · ${formatSyncTime(mailStateSync.lastSyncedAt)}` : ''}`
        : mailStateSync.phase === 'migration-pending'
          ? 'Local only until migration is applied'
          : mailStateSync.phase === 'error'
            ? 'Sync paused · click to retry'
            : mailStateSync.phase === 'local-only'
              ? mailStateSync.error || 'Local only'
              : 'Sync ready';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          {mailStateSync.phase === 'syncing' ? (
            <Loader2 className="size-3 animate-spin text-primary" />
          ) : (
            <Cloud className="size-3 text-primary" />
          )}
          <span>{syncPillText}</span>
        </span>
        {mailStateSync.phase !== 'local-only' && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            disabled={mailStateSync.phase === 'syncing'}
            onClick={async () => {
              await triggerMailStateSync(true);
              await onChanged();
            }}
          >
            <RefreshCw className={mailStateSync.phase === 'syncing' ? 'size-3 animate-spin' : 'size-3'} />
            Sync rules
          </Button>
        )}
      </div>

      <Card className="gap-3 p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                Auto-mute newsletters &amp; marketing
              </h2>
              <Badge variant={newsletterMuteEnabled ? 'default' : 'outline'} className="font-normal">
                {newsletterMuteEnabled ? 'On' : 'Off'}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Mutes mailing lists and promotional mail automatically. Add Keep rules below for vendors or portals you always want in your queue.
            </p>
          </div>
          <Switch
            aria-label="Auto-mute newsletters and marketing"
            checked={newsletterMuteEnabled}
            disabled={togglingNewsletter || loading}
            onCheckedChange={(checked) => void handleToggleNewsletterMute(checked)}
          />
        </div>
      </Card>

      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                Automatic from BuildTrack Contacts
              </h2>
              <Badge variant={crmAutoLinkEnabled ? 'default' : 'outline'} className="font-normal">
                {crmAutoLinkEnabled ? 'On' : 'Off'}
              </Badge>
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
              <Checkbox
                checked={crmAutoLinkEnabled}
                disabled={togglingCrmAutoLink || loading}
                onCheckedChange={(checked) => void handleToggleCrmAutoLink(checked === true)}
              />
              <span>Auto-link emails from BuildTrack job &amp; project contacts</span>
            </label>
            <p className="text-xs text-muted-foreground">
              Single-job contacts link automatically. Multi-job contacts always link to their contact record and only link to a job when thread participants or the subject narrow it to one job. Manual unlinks are always respected.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={scanningCrmAutoLink || loading}
            onClick={() => void handleScanExistingEmails()}
          >
            {scanningCrmAutoLink ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {scanningCrmAutoLink ? 'Scanning…' : 'Scan existing emails'}
          </Button>
        </div>

        {crmScanMessage && (
          <div className="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-foreground">
            {crmScanMessage}
          </div>
        )}
        {crmScanError && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {crmScanError}
          </div>
        )}
      </Card>

      <Card className="gap-3 p-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Add rule</h2>
          <p className="text-xs text-muted-foreground">
            Always-allow (keep) rules override mute rules. Auto-link rules connect existing and future emails to and from a person or domain to a Job or Project until you remove the rule.
          </p>
        </div>

        <form onSubmit={(e) => void handleAdd(e)} className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Rule action"
            className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
            value={action}
            onChange={(e) => handleActionChange(e.target.value as MailRuleAction)}
            disabled={submitting}
          >
            <option value="ignore">Mute (ignore)</option>
            <option value="keep">Always allow (keep)</option>
            <option value="auto_link">Auto-link to job/project</option>
          </select>

          <select
            aria-label="Rule match type"
            className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
            value={matchType}
            onChange={(e) => {
              setMatchType(e.target.value as MailRuleMatchType);
              setError(null);
            }}
            disabled={submitting}
          >
            {availableMatchTypes.map((mt) => (
              <option key={mt} value={mt}>
                {action === 'auto_link' && mt !== 'list_unsubscribe'
                  ? AUTO_LINK_MATCH_TYPE_LABELS[mt]
                  : MATCH_TYPE_LABELS[mt]}
              </option>
            ))}
          </select>

          {matchType !== 'list_unsubscribe' ? (
            <Input
              value={matchValue}
              onChange={(e) => setMatchValue(e.target.value)}
              placeholder={placeholders[matchType]}
              aria-label="Rule match value"
              className="min-w-56 flex-1"
              disabled={submitting}
            />
          ) : (
            <span className="text-xs text-muted-foreground">
              Matches mailing lists, bulk headers (<code className="rounded bg-muted px-1 py-0.5">List-Unsubscribe</code>, <code className="rounded bg-muted px-1 py-0.5">Precedence: bulk</code>), and Gmail Promotions.
            </span>
          )}

          {action === 'auto_link' && (
            <select
              aria-label="Target job or project"
              className="b-input h-9 min-w-48 rounded-md border bg-card px-2.5 text-sm"
              value={targetKey}
              onChange={(e) => {
                setTargetKey(e.target.value);
                setError(null);
              }}
              disabled={submitting}
            >
              <option value="">Choose job or project…</option>
              {db.jobs.length > 0 && (
                <optgroup label="Jobs">
                  {db.jobs.map((j) => (
                    <option key={j.id} value={`jobs:${j.id}`}>
                      {j.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {db.projects.length > 0 && (
                <optgroup label="Projects">
                  {db.projects.map((p) => (
                    <option key={p.id} value={`projects:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          )}

          <Button
            type="submit"
            size="sm"
            disabled={
              submitting ||
              (matchType !== 'list_unsubscribe' && !matchValue.trim()) ||
              (action === 'auto_link' && !targetKey)
            }
          >
            <Plus className="size-3.5" />
            {submitting ? 'Adding…' : 'Add rule'}
          </Button>
        </form>

        {resultBanner && (
          <div className="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-foreground">
            {resultBanner}
          </div>
        )}
        {error && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}
      </Card>

      <Card className="overflow-hidden py-0">
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5">Match type</TableHead>
              <TableHead>Value</TableHead>
              <TableHead>Action</TableHead>
              <TableHead className="hidden sm:table-cell">Created</TableHead>
              <TableHead className="w-24 pr-5 text-right">Remove</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rules.map((rule) => (
              <TableRow key={rule.id}>
                <TableCell className="pl-5">
                  <Badge variant="outline" className="font-normal">
                    {matchTypeLabel(rule)}
                  </Badge>
                </TableCell>
                <TableCell className="font-mono text-xs text-foreground">
                  {rule.matchType === 'list_unsubscribe' && (rule.matchValue === '*' || rule.matchValue === '')
                    ? 'Newsletters, bulk & promotions'
                    : rule.matchValue}
                </TableCell>
                <TableCell>{actionCell(rule, db)}</TableCell>
                <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                  {fmtDate(rule.createdAt)}
                </TableCell>
                <TableCell className="pr-5 text-right">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-muted-foreground hover:text-destructive"
                    disabled={deletingId === rule.id}
                    aria-label={`Delete rule ${rule.matchValue}`}
                    onClick={() => void handleDelete(rule.id)}
                  >
                    <Trash2 className="size-3.5" />
                    Delete
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rules.length === 0 && !loading && (
          <Empty>
            No mail rules yet. Turn on newsletter auto-muting above, add a Keep, Mute, or Auto-link rule, or use Always link / Mute on any email thread.
          </Empty>
        )}
      </Card>
    </div>
  );
}

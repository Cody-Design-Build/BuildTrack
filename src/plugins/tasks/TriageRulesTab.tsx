// Mail mute and allowlist rules manager sub-tab for Desktop Email Triage (/email).
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Empty } from '../../components/Detail';
import {
  desktop,
  type LocalMailRule,
  type MailRuleAction,
  type MailRuleMatchType,
} from '../../desktop';
import { fmtDate, plural } from '../../model';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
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
import { dispatchTriageChanged } from './triage-helpers';

type EditableRuleAction = Extract<MailRuleAction, 'ignore' | 'keep'>;

const MATCH_TYPE_LABELS: Record<MailRuleMatchType, string> = {
  sender_email: 'Sender email',
  sender_domain: 'Sender domain',
  subject_contains: 'Subject contains',
  list_unsubscribe: 'Mailing list / bulk',
};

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

function isNewsletterAutoMuteRule(rule: LocalMailRule): boolean {
  const val = rule.matchValue.trim();
  return (
    rule.action === 'ignore' &&
    rule.matchType === 'list_unsubscribe' &&
    (val === '*' || val === '')
  );
}

function actionBadge(action: MailRuleAction) {
  if (action === 'keep') {
    return (
      <Badge variant="default" className="font-normal">
        Always allow
      </Badge>
    );
  }
  if (action === 'ignore') {
    return (
      <Badge variant="secondary" className="font-normal">
        Muted
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="font-normal">
      Auto-link
    </Badge>
  );
}

export interface TriageRulesTabProps {
  rules: LocalMailRule[];
  loading: boolean;
  onChanged: () => Promise<void> | void;
}

export function TriageRulesTab({ rules, loading, onChanged }: TriageRulesTabProps) {
  const [action, setAction] = useState<EditableRuleAction>('ignore');
  const [matchType, setMatchType] = useState<MailRuleMatchType>('sender_domain');
  const [matchValue, setMatchValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [togglingNewsletter, setTogglingNewsletter] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultBanner, setResultBanner] = useState<string | null>(null);

  const newsletterMuteRule = rules.find(isNewsletterAutoMuteRule);
  const newsletterMuteEnabled = Boolean(newsletterMuteRule);
  const placeholders = action === 'keep' ? KEEP_PLACEHOLDERS : IGNORE_PLACEHOLDERS;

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
    setSubmitting(true);
    setError(null);
    setResultBanner(null);
    try {
      const res = await bridge.addMailRule({
        matchType,
        matchValue: value,
        action,
      });
      setMatchValue('');
      if (action === 'keep') {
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

  return (
    <div className="flex flex-col gap-4">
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
        <div>
          <h2 className="text-sm font-semibold text-foreground">Add rule</h2>
          <p className="text-xs text-muted-foreground">
            Always-allow (keep) rules override mute rules. Muted mail stays out of your triage queue and skips downloading bodies on future syncs.
          </p>
        </div>

        <form onSubmit={(e) => void handleAdd(e)} className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Rule action"
            className="b-input h-9 rounded-md border bg-card px-2.5 text-sm"
            value={action}
            onChange={(e) => {
              setAction(e.target.value as EditableRuleAction);
              setError(null);
            }}
            disabled={submitting}
          >
            <option value="ignore">Mute (ignore)</option>
            <option value="keep">Always allow (keep)</option>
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
            {(Object.keys(MATCH_TYPE_LABELS) as MailRuleMatchType[]).map((mt) => (
              <option key={mt} value={mt}>
                {MATCH_TYPE_LABELS[mt]}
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

          <Button
            type="submit"
            size="sm"
            disabled={submitting || (matchType !== 'list_unsubscribe' && !matchValue.trim())}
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
                    {MATCH_TYPE_LABELS[rule.matchType] ?? rule.matchType}
                  </Badge>
                </TableCell>
                <TableCell className="font-mono text-xs text-foreground">
                  {rule.matchType === 'list_unsubscribe' && (rule.matchValue === '*' || rule.matchValue === '')
                    ? 'Newsletters, bulk & promotions'
                    : rule.matchValue}
                </TableCell>
                <TableCell>{actionBadge(rule.action)}</TableCell>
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
            No mail rules yet. Turn on newsletter auto-muting above, add a Keep or Mute rule, or use Mute on any email thread in the Queue.
          </Empty>
        )}
      </Card>
    </div>
  );
}

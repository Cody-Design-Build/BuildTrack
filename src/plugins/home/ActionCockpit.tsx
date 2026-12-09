import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import { buildOperationsPulse, type ActionItem, type ActionSeverity, type WaitingOnOtherItem } from '../../core/action-brief';
import { STATUS_TONE } from '../../colors';
import { Pill } from '../../components/Status';
import { fmtDate, meOf, money } from '../../model';
import { useStore } from '../../store';
import { usePlugins } from '../registry';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

const DEFAULT_LIMIT = 10;

const SEVERITY_META: Record<ActionSeverity, { label: string; color: string }> = {
  urgent: { label: 'Urgent', color: STATUS_TONE.alert },
  high: { label: 'High', color: STATUS_TONE.pending },
  normal: { label: 'Normal', color: STATUS_TONE.draft },
};

const WAITING_KIND_LABEL: Record<WaitingOnOtherItem['kind'], string> = {
  proposal: 'Proposal',
};

function formatActionTiming(item: ActionItem): string {
  const { category, daysAge, dueOrSince } = item;
  if (
    category === 'invoice_overdue' ||
    category === 'bill_overdue' ||
    category === 'schedule_slipping'
  ) {
    if (daysAge !== undefined && daysAge > 0) return `${daysAge}d overdue`;
  }
  if (category === 'invoice_due_soon') {
    if (daysAge === 0) return 'Due today';
    if (daysAge !== undefined && daysAge < 0) return `Due in ${-daysAge}d`;
  }
  if (category === 'schedule_upcoming') {
    if (daysAge === 0) return 'Starts today';
    if (daysAge !== undefined && daysAge < 0) return `Starts in ${-daysAge}d`;
  }
  if (category === 'proposal_unsigned') {
    if (daysAge !== undefined && daysAge > 0) return `Sent ${daysAge}d ago`;
  }
  if (category === 'procurement_risk') {
    if (daysAge !== undefined) {
      if (daysAge > 0) return `${daysAge}d past need`;
      if (daysAge === 0) return 'Needed today';
      return `Needed in ${-daysAge}d`;
    }
  }
  return dueOrSince ? fmtDate(dueOrSince) : '';
}

export function ActionCockpit() {
  const { db } = useStore();
  const activePlugins = usePlugins();
  const me = meOf(db);

  const [mode, setMode] = useState<'action' | 'waiting'>('action');
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [showAll, setShowAll] = useState(false);

  const pulse = useMemo(
    () =>
      buildOperationsPulse(db, activePlugins, {
        ...(me ? { actingUserId: me.id } : {}),
        mineOnly: Boolean(me && scope === 'mine'),
      }),
    [db, activePlugins, me, scope],
  );

  const actionItems = pulse.needsAction;
  const waitingItems = pulse.waitingOnOthers;
  const currentCount = mode === 'action' ? actionItems.length : waitingItems.length;
  const visibleActionItems = showAll ? actionItems : actionItems.slice(0, DEFAULT_LIMIT);
  const visibleWaitingItems = showAll ? waitingItems : waitingItems.slice(0, DEFAULT_LIMIT);

  return (
    <Card className="mb-6 gap-0 overflow-hidden py-0">
      <CardHeader className="flex flex-col gap-3 border-b px-5 py-4 sm:flex-row sm:items-center sm:justify-between [.border-b]:pb-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <CardTitle className="text-[15px]">Needs your action</CardTitle>
          {pulse.summary.urgent > 0 && (
            <Pill label={`${pulse.summary.urgent} urgent`} color={STATUS_TONE.alert} />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={mode}
            onValueChange={(v) => {
              setMode(v as 'action' | 'waiting');
              setShowAll(false);
            }}
          >
            <TabsList>
              <TabsTrigger value="action" className="gap-1.5">
                <span>Needs action</span>
                <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">
                  {pulse.summary.totalActions}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="waiting" className="gap-1.5">
                <span>Waiting on others</span>
                <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">
                  {pulse.summary.waitingOnOthers}
                </Badge>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {me && (
            <Tabs
              value={scope}
              onValueChange={(v) => {
                setScope(v as 'all' | 'mine');
                setShowAll(false);
              }}
            >
              <TabsList>
                <TabsTrigger value="all">All team</TabsTrigger>
                <TabsTrigger value="mine">Mine</TabsTrigger>
              </TabsList>
            </Tabs>
          )}
        </div>
      </CardHeader>

      {currentCount === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 px-5 py-10 text-center">
          <CheckCircle2 className="size-5 text-muted-foreground/70" />
          <p className="text-sm text-muted-foreground">
            {mode === 'action' ? 'All clear — nothing urgent right now.' : 'Nothing waiting on others right now.'}
          </p>
        </div>
      ) : mode === 'action' ? (
        <div className="divide-y">
          {visibleActionItems.map((item) => {
            const sev = SEVERITY_META[item.severity];
            const timing = formatActionTiming(item);
            return (
              <Link
                key={item.id}
                to={item.href}
                className="group flex items-center gap-3 px-5 py-3 outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60"
              >
                <div className="w-[72px] shrink-0">
                  <Pill label={sev.label} color={sev.color} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground group-hover:underline group-hover:underline-offset-2">
                    {item.title}
                  </div>
                  {item.subtitle && (
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">{item.subtitle}</div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-3 text-right">
                  <div className="flex flex-col items-end">
                    {item.amount !== undefined && (
                      <span className="text-sm font-semibold tabular-nums text-foreground">
                        {money(item.amount)}
                      </span>
                    )}
                    {timing && (
                      <span className="text-xs tabular-nums text-muted-foreground">{timing}</span>
                    )}
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="divide-y">
          {visibleWaitingItems.map((item) => {
            const subtitle = [item.waitingOn, item.jobName, item.note].filter(Boolean).join(' · ');
            const timing =
              item.daysWaiting !== undefined && item.daysWaiting > 0
                ? `${item.daysWaiting}d waiting`
                : item.since
                  ? fmtDate(item.since)
                  : '';
            return (
              <Link
                key={item.id}
                to={item.href}
                className="group flex items-center gap-3 px-5 py-3 outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60"
              >
                <div className="w-[72px] shrink-0">
                  <Badge variant="secondary" className="font-medium">
                    {WAITING_KIND_LABEL[item.kind]}
                  </Badge>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground group-hover:underline group-hover:underline-offset-2">
                    {item.title}
                  </div>
                  {subtitle && (
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-3 text-right">
                  <div className="flex flex-col items-end">
                    {item.amount !== undefined && (
                      <span className="text-sm font-semibold tabular-nums text-foreground">
                        {money(item.amount)}
                      </span>
                    )}
                    {timing && (
                      <span className="text-xs tabular-nums text-muted-foreground">{timing}</span>
                    )}
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </div>
              </Link>
            );
          })}
        </div>
      )}

      {currentCount > DEFAULT_LIMIT && (
        <CardFooter className="justify-center border-t bg-muted/30 px-5 py-2.5 [.border-t]:pt-2.5">
          <Button variant="ghost" size="sm" onClick={() => setShowAll((prev) => !prev)}>
            {showAll ? 'Show fewer' : `Show all (${currentCount})`}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

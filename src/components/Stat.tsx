// One figure in a row of headline numbers (list pages, a job's tabs, Home).
import { Link } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { Card, CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';

/**
 * A headline figure: a label, the value, and an optional line under it (`sub`) and progress bar.
 * `tone="bad"` shows the value in the danger colour. With `to` (and an `icon`) it's a larger card
 * that links somewhere, as on Home.
 */
export function Stat({ label, value, sub, tone, bar, icon: Icon, to }: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'bad';
  bar?: { pct: number; color: string };
  icon?: LucideIcon;
  to?: string;
}) {
  if (to) {
    return (
      <Link to={to} className="group outline-none">
        <Card className="gap-3 py-5 transition-shadow group-hover:shadow-md group-focus-visible:ring-[3px] group-focus-visible:ring-ring/40">
          <CardHeader className="px-5">
            <CardDescription className="font-medium">{label}</CardDescription>
            {Icon && (
              <CardAction>
                <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Icon className="size-4" />
                </span>
              </CardAction>
            )}
          </CardHeader>
          <CardContent className="px-5">
            <div className={'truncate text-xl font-semibold tracking-tight tabular-nums sm:text-2xl ' + (tone === 'bad' ? 'text-destructive' : 'text-foreground')}>{value}</div>
            {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
          </CardContent>
        </Card>
      </Link>
    );
  }
  return (
    <div className="card stat">
      <span className="stat-label">{label}</span>
      <b className={tone === 'bad' ? 'text-destructive' : undefined}>{value}</b>
      {bar && <span className="bar-track"><span className="bar-fill" style={{ width: `${Math.min(100, Math.max(0, bar.pct))}%`, background: bar.color }} /></span>}
      {sub && <span className="muted small-text">{sub}</span>}
    </div>
  );
}

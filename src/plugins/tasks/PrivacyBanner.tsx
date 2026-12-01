// Compact local-only privacy badge/popover and optional banner for Desktop local tools.
import { Lock } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export function LocalOnlyBadge({
  noun = 'emails',
  shareHint = 'Only updates you Approve & share are saved to BuildTrack for your team.',
  className,
}: {
  noun?: string;
  shareHint?: string;
  className?: string;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
            className,
          )}
          title="Stored only on this computer"
        >
          <Lock className="size-3.5 shrink-0 text-primary" />
          <span>Local only</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 text-xs leading-relaxed">
        <div className="flex items-start gap-2">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <div className="space-y-1">
            <div className="font-semibold text-foreground">Stored only on this computer</div>
            <p className="text-muted-foreground">
              Your {noun} are never uploaded to the cloud automatically. {shareHint}
            </p>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function PrivacyBanner({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <div
      role="note"
      className={cn(
        'flex items-start gap-2.5 rounded-lg border border-border bg-muted/50 text-foreground',
        compact ? 'px-3 py-2 text-xs' : 'px-4 py-2.5 text-sm',
        className,
      )}
    >
      <Lock className={cn('shrink-0 text-primary', compact ? 'mt-0.5 size-3.5' : 'mt-0.5 size-4')} />
      <p className="leading-snug text-muted-foreground">
        <strong className="font-semibold text-foreground">Stored only on this computer</strong>
        {' — '}
        Your emails are never uploaded to the cloud. Only updates you{' '}
        <strong className="font-semibold text-foreground">Approve &amp; share</strong> are saved to BuildTrack for your team.
      </p>
    </div>
  );
}

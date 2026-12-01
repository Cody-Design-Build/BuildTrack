// Persistent local-only privacy notice for Desktop email triage and CRM mail drawers.
import { Lock } from 'lucide-react';
import { cn } from '@/lib/utils';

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

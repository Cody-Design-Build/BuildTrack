import { useState, type ReactNode } from 'react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog';

export const selectClass = 'w-full min-w-0 rounded-md border bg-background p-2 text-sm';

export function CollectionReview({
  title,
  description,
  invalid,
  children,
  save,
  onClose,
  remove = false,
}: {
  title: string;
  description: string;
  invalid: boolean;
  children: (review: boolean) => ReactNode;
  save: () => Promise<void>;
  onClose: () => void;
  remove?: boolean;
}) {
  const [review, setReview] = useState(remove);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit() {
    setBusy(true);
    try {
      await save();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to save. Check access and try again.');
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent data-agent-ui className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]">
        <DialogTitle>{review && !remove ? 'Review changes' : title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 text-sm">
          {children(review)}
          {message && <p role="alert">{message}</p>}
          <div className="flex flex-wrap gap-2">
            {review ? (
              <Button
                disabled={invalid}
                variant={remove ? 'destructive' : 'default'}
                onClick={(e) => {
                  if (e.isTrusted) void submit();
                }}
              >
                {remove ? 'Delete row' : 'Save'}
              </Button>
            ) : (
              <Button disabled={invalid} onClick={() => setReview(true)}>
                Review changes
              </Button>
            )}
            {review && !remove && (
              <Button
                variant="outline"
                onClick={() => {
                  setReview(false);
                  setMessage('');
                }}
              >
                Back
              </Button>
            )}
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </fieldset>
      </DialogContent>
    </Dialog>
  );
}

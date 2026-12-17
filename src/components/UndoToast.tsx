// Non-blocking floating Undo/Redo toast rendered in the app shell after direct-manipulation edits.
import { Redo2, Undo2, X } from 'lucide-react';
import { useStore } from '../store';

export function UndoToast() {
  const { toast, dismissToast, undo, redo, canUndo, canRedo } = useStore();
  if (!toast) return null;

  const showUndo = toast.kind !== 'undo' && canUndo;
  const showRedo = toast.kind === 'undo' && canRedo;

  return (
    <div className="bt-undo-toast" role="status" aria-live="polite">
      <span className="bt-undo-toast-text">{toast.label}</span>
      {showUndo && (
        <button type="button" className="bt-undo-toast-btn" onClick={undo}>
          <Undo2 size={13} /> Undo
        </button>
      )}
      {showRedo && (
        <button type="button" className="bt-undo-toast-btn" onClick={redo}>
          <Redo2 size={13} /> Redo
        </button>
      )}
      <button type="button" className="bt-undo-toast-close" aria-label="Dismiss notification" onClick={dismissToast}>
        <X size={13} />
      </button>
    </div>
  );
}

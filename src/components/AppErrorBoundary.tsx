// Top-level React error boundary so an uncaught page error never leaves a blank/black screen.
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';

interface State {
  error: Error | null;
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[BuildTrack] Uncaught render error:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const message = this.state.error.message || 'An unexpected error occurred while rendering this page.';
    const missingModule = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(message);
    return (
      <div className="flex min-h-svh items-center justify-center bg-background p-6 text-foreground">
        <div className="w-full max-w-md rounded-xl border bg-card p-6 shadow-sm">
          <div className="mb-3 flex items-center gap-2.5 text-destructive">
            <AlertTriangle className="size-5 shrink-0" />
            <h1 className="text-base font-semibold text-foreground">{missingModule ? 'This page couldn’t finish loading' : 'Something went wrong on this page'}</h1>
          </div>
          {missingModule ? (
            <p className="mb-5 text-sm text-muted-foreground">
              BuildTrack may have updated since you opened this tab. Check your connection and reload to reopen this page.
            </p>
          ) : (
            <p className="mb-5 break-words rounded-md bg-muted/60 p-3 font-mono text-xs text-muted-foreground">
              {message}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                window.location.assign('/');
              }}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Home className="size-4" />
              Go to Dashboard
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-9 items-center gap-2 rounded-md border bg-background px-3.5 text-sm font-medium text-foreground hover:bg-muted"
            >
              <RefreshCw className="size-4" />
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}

// /desktop-auth: OAuth callback bridge for BuildTrack Desktop.
// Supabase redirects here in the user's system browser with session tokens in the URL hash
// and the desktop app's ephemeral loopback port + nonce in the query string. This page
// strips the tokens from the address bar and posts them to 127.0.0.1:<port>/auth-handoff.
// Rendered outside CloudGate in main.tsx so the browser never loads company data here.
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { LogoMark } from '../components/LogoMark';

type ParsedHandoff =
  | { ok: true; port: number; nonce: string; accessToken: string; refreshToken: string }
  | { ok: false; message: string };

const NONCE_RE = /^[a-f0-9]{16,128}$/i;

function parseHandoff(search: string, hash: string): ParsedHandoff {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));

  const oauthError =
    fragment.get('error_description') ||
    query.get('error_description') ||
    fragment.get('error') ||
    query.get('error');
  if (oauthError) {
    return { ok: false, message: oauthError.replace(/\+/g, ' ') };
  }

  const rawPort = query.get('port')?.trim() ?? '';
  const port = /^\d+$/.test(rawPort) ? Number(rawPort) : NaN;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return {
      ok: false,
      message: 'This sign-in link is missing a valid BuildTrack Desktop port. Return to BuildTrack Desktop and try signing in again.',
    };
  }

  const nonce = query.get('nonce')?.trim() ?? '';
  if (!NONCE_RE.test(nonce)) {
    return {
      ok: false,
      message: 'This sign-in link is missing a valid verification nonce. Return to BuildTrack Desktop and try signing in again.',
    };
  }

  const accessToken = fragment.get('access_token')?.trim() ?? '';
  const refreshToken = fragment.get('refresh_token')?.trim() ?? '';
  if (!accessToken || !refreshToken) {
    return {
      ok: false,
      message: 'Google sign-in did not return session tokens. Return to BuildTrack Desktop and try signing in again.',
    };
  }

  return { ok: true, port, nonce, accessToken, refreshToken };
}

type Status =
  | { kind: 'sending' }
  | { kind: 'done' }
  | { kind: 'fallback' }
  | { kind: 'error'; message: string };

export default function DesktopAuth() {
  const [handoff] = useState<ParsedHandoff>(() => parseHandoff(window.location.search, window.location.hash));
  const [status, setStatus] = useState<Status>(() =>
    handoff.ok ? { kind: 'sending' } : { kind: 'error', message: handoff.message },
  );
  const startedRef = useRef(false);
  const autoSubmittedRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    if (window.location.hash || window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    if (!handoff.ok || startedRef.current) return;
    startedRef.current = true;

    void (async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${handoff.port}/auth-handoff`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nonce: handoff.nonce,
            access_token: handoff.accessToken,
            refresh_token: handoff.refreshToken,
          }),
        });
        if (res.ok) {
          setStatus({ kind: 'done' });
        } else {
          setStatus({
            kind: 'error',
            message: 'This sign-in session expired or did not match BuildTrack Desktop. Return to the desktop app and try again.',
          });
        }
      } catch {
        // Browsers such as Safari may block HTTPS -> http://127.0.0.1 fetch(); fall back to a standard form POST.
        setStatus({ kind: 'fallback' });
      }
    })();
  }, [handoff]);

  useEffect(() => {
    if (status.kind !== 'fallback' || autoSubmittedRef.current) return;
    autoSubmittedRef.current = true;
    formRef.current?.submit();
  }, [status.kind]);

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4 text-foreground">
      <main className="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-xl font-semibold tracking-tight">
          <LogoMark className="size-7" />
          BuildTrack
        </div>

        {status.kind === 'sending' && (
          <>
            <h1 className="mb-2 text-base font-semibold">Finishing sign-in…</h1>
            <p className="text-sm text-muted-foreground">
              Sending your session to BuildTrack Desktop.
            </p>
          </>
        )}

        {status.kind === 'done' && (
          <>
            <div className="mb-3 flex justify-center">
              <CheckCircle2 className="size-9 text-[var(--success-strong)]" aria-hidden />
            </div>
            <h1 className="mb-2 text-base font-semibold">Signed in to BuildTrack Desktop</h1>
            <p className="text-sm text-muted-foreground">
              You can close this tab and return to the app.
            </p>
          </>
        )}

        {status.kind === 'fallback' && handoff.ok && (
          <>
            <h1 className="mb-2 text-base font-semibold">Finish signing in to BuildTrack Desktop</h1>
            <p className="mb-5 text-sm text-muted-foreground">
              Your browser blocked the automatic handoff to BuildTrack Desktop. Click below to finish signing in.
            </p>
            <form
              ref={formRef}
              method="POST"
              action={`http://127.0.0.1:${handoff.port}/auth-handoff`}
            >
              <input type="hidden" name="nonce" value={handoff.nonce} />
              <input type="hidden" name="access_token" value={handoff.accessToken} />
              <input type="hidden" name="refresh_token" value={handoff.refreshToken} />
              <button
                type="submit"
                className="w-full rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                Finish signing in to BuildTrack Desktop
              </button>
            </form>
          </>
        )}

        {status.kind === 'error' && (
          <>
            <div className="mb-3 flex justify-center">
              <AlertCircle className="size-9 text-destructive" aria-hidden />
            </div>
            <h1 className="mb-2 text-base font-semibold">Couldn’t finish desktop sign-in</h1>
            <p className="mb-6 break-words text-sm text-muted-foreground">{status.message}</p>
            <a
              href="/"
              className="inline-flex items-center justify-center rounded-md border px-4 py-2 text-sm font-medium transition-colors hover:bg-muted"
            >
              Open BuildTrack in this browser
            </a>
          </>
        )}
      </main>
    </div>
  );
}

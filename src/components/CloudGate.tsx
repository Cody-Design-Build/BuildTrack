import { closeNativeWorkspace, hostedAgent } from '../nativeWorkspace';
// Sign-in and first load when BuildTrack is connected to Supabase. Without a
// Supabase connection it just renders the app on this browser's storage.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { LogOut } from 'lucide-react';
import { WorkspaceLaunch } from './WorkspaceLaunch';
import { PasswordSetup } from './PasswordSetup';
import { LogoMark } from './LogoMark';
import { acceptInvites, cloud, savePending, signedInAccount, currentCompany, myCompanies, isTeamMember, loadDb, openCompany, saveChanges, teamIsSetUp, uploadDb, SSO_PROVIDER, TEAM_DOMAIN } from '../cloud';
import { companyReturn } from '../companyLogin';
import { KEY, fromCloud, withTeamMember } from '../store';
import { seed } from '../seed';
import type { Db } from '../data';

type State =
  | { step: 'checking' }
  | { step: 'workspace' }
  | { step: 'signed-out'; explicit: boolean }
  | { step: 'not-allowed'; email: string; setUp: boolean }
  | { step: 'loading'; note: string }
  | { step: 'ready'; db: Db; userId: string }
  | { step: 'failed'; message: string };

export function CloudGate({ children }: { children: (initial: Db | undefined) => ReactNode }) {
  const signedOut = useRef(false);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [state, setState] = useState<State>({ step: 'checking' });

  useEffect(() => {
    if (!cloud) return;
    cloud.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = cloud.auth.onAuthStateChange((event, s) => {
      if (event === 'SIGNED_OUT') {
        signedOut.current = true;
        try{for(const key of Object.keys(sessionStorage))if(key.startsWith('bt-agent:'))sessionStorage.removeItem(key)}catch{}
      }
      if (s) signedOut.current = false;
      setSession(s);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  useEffect(() => {
    if (!cloud || session === undefined) return;
    if (!session) {
      setState({ step: 'signed-out', explicit: signedOut.current });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        setState({ step: 'loading', note: 'Loading your team’s data…' });
        // Use any invites for this email (joining a company, or starting a new one).
        await acceptInvites().catch(() => 0);
        if (!(await isTeamMember())) {
          const setUp = await teamIsSetUp().catch(() => true);
          if (!cancelled) setState({ step: 'not-allowed', email: session.user.email ?? 'This account', setUp });
          return;
        }
        await openCompany();
        if (location.pathname === '/' && new URLSearchParams(location.search).get('workspace') === '1') {
          if (!cancelled && hostedAgent) location.replace('/agent');
          else if (!cancelled) setState({ step: 'workspace' });
          return;
        }
        const snapshot = await loadDb();
        let db: Db;
        if (snapshot.kind === 'partial') {
          db = snapshot.db;
        } else if (snapshot.db) {
          const saved = snapshot.db;
          // Run the same upgrades as browser data (e.g. sample records for a newer
          // feature), save what they added, and make sure every list exists.
          db = fromCloud(saved);
          db = withTeamMember(db, signedInAccount()); // first sign-in: put them on the team list
          await saveChanges(saved, db);
        } else {
          // A new company's first sign-in: start it on the sample data. (Never this browser's
          // saved copy, which may be another company's data.)
          if (!cancelled) setState({ step: 'loading', note: 'Setting up your company’s data…' });
          db = seed();
          const company = myCompanies().find((c) => c.id === currentCompany());
          if (company?.name) db = { ...db, companyName: company.name };
          db = withTeamMember(db, signedInAccount());
          await uploadDb(db);
        }
        if (!cancelled) setState({ step: 'ready', db, userId: session.user.id });
      } catch (e) {
        if (!cancelled) setState({ step: 'failed', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
    // Only re-run when a different person signs in, not on token refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session === undefined, userId]);

  if (!cloud) return <>{children(undefined)}</>;
  if (state.step === 'ready') return state.userId === userId ? <>{children(state.db)}</> : <Screen state={{step: 'checking'}} />;
  return <Screen state={state} />;
}

function signInWeb() {
  cloud!.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: companyReturn(window.location.href).redirectTo,
      queryParams: { prompt: 'select_account', ...(TEAM_DOMAIN ? { hd: TEAM_DOMAIN } : {}) },
    },
  });
}

/**
 * Signs out: saves anything still pending, then removes this browser's copy of the
 * company's data and files, so the next person on a shared computer finds nothing.
 */
export async function signOut() {
  if (!cloud) return;
  await savePending().catch(() => {});
  await closeNativeWorkspace().catch(() => {});
  await cloud.auth.signOut();
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem('bt-company');
  } catch {
    /* private window */
  }
  indexedDB.deleteDatabase('buildtrack-files');
  const logout = import.meta.env.VITE_SSO_LOGOUT_URL;
  if (SSO_PROVIDER && logout?.startsWith('https://')) window.location.replace(logout);
}

function Screen({ state }: { state: State }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4 text-foreground">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8 text-center shadow-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-xl font-semibold tracking-tight">
          <LogoMark className="size-7" />
          BuildTrack
        </div>
        {state.step === 'workspace' && <WorkspaceLaunch />}
        {(state.step === 'checking' || state.step === 'loading') && (
          <p className="text-sm text-muted-foreground">{state.step === 'loading' ? state.note : 'Checking sign-in…'}</p>
        )}
        {state.step === 'signed-out' && (SSO_PROVIDER ? <CompanySignIn signedOut={state.explicit} /> : <SignIn />)}

        {state.step === 'not-allowed' && (
          <>
            {state.setUp ? (
              <p className="mb-6 text-sm text-muted-foreground">
                <b className="text-foreground">{state.email}</b> isn’t on a BuildTrack team. BuildTrack is invite-only: ask an owner or admin of your company to invite this address, then sign in again within 7 days.
              </p>
            ) : (
              <p className="mb-6 text-left text-sm text-muted-foreground">
                This BuildTrack has no owner yet, so nobody can sign in. Whoever installed it needs to invite the first owner with{' '}
                <code className="rounded bg-muted px-1 font-mono text-xs text-foreground">npm run invite:owner -- you@yourcompany.com "Your Company"</code>{' '}
                (see “Run BuildTrack for your team” in the docs).
              </p>
            )}
            <button type="button" onClick={signOut} className="inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm hover:bg-muted">
              <LogOut className="size-4" /> Use a different account
            </button>
          </>
        )}
        {state.step === 'failed' && (
          <>
            <p className="mb-2 text-sm">Couldn’t load the team’s data.</p>
            <p className="mb-6 break-words text-xs text-muted-foreground">{state.message}</p>
            <div className="flex justify-center gap-2">
              <button type="button" onClick={() => window.location.reload()} className="rounded-md border px-4 py-2 text-sm hover:bg-muted">
                Try again
              </button>
              <button type="button" onClick={signOut} className="rounded-md border px-4 py-2 text-sm hover:bg-muted">
                Sign out
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function CompanySignIn({ signedOut }: { signedOut: boolean }) {
  const [failed, setFailed] = useState(() => companyReturn(window.location.href).callback);
  const started = useRef(false);

  async function start() {
    if (!cloud || !SSO_PROVIDER || started.current) return;
    started.current = true;
    try {
      const { redirectTo } = companyReturn(window.location.href);
      const { data, error } = await cloud.auth.signInWithOAuth({
        provider: SSO_PROVIDER,
        options: { redirectTo, skipBrowserRedirect: true },
      });
      if (error) throw error;
      window.location.replace(data.url);
    } catch {
      started.current = false;
      setFailed(true);
    }
  }

  useEffect(() => {
    if (!failed && !signedOut) void start();
  }, [failed, signedOut]);

  if (!failed && !signedOut) return <p role="status" className="text-sm text-muted-foreground">Opening company sign-in…</p>;
  return (
    <div className="space-y-5">
      <p role="status" className="text-sm text-muted-foreground">
        {failed ? 'Sign-in didn’t finish. Check that your company email has a BuildTrack invitation.' : 'You’re signed out of BuildTrack.'}
      </p>
      <button type="button" onClick={start} className={primary}>{failed ? 'Try again' : 'Sign in'}</button>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

const input = 'w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring';
const primary = 'w-full rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50';

const LAST_EMAIL_KEY = 'bt-last-email';

function SignIn() {
  const [email, setEmail] = useState(() => {
    try {
      return localStorage.getItem(LAST_EMAIL_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [method, setMethod] = useState<'password' | 'code' | 'setup'>('password');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  // A refused Google sign-in (no invite for that account) comes back in the address.
  const [error, setError] = useState(() => {
    const p = new URLSearchParams(window.location.hash.slice(1) || window.location.search);
    return p.get('error_description')?.replace(/\+/g, ' ') ?? '';
  });

  const send = async (e?: FormEvent<HTMLFormElement>) => {
    e?.preventDefault();
    const trimmed = email.trim();
    if (!trimmed.includes('@')) {
      setError('Enter your email address.');
      return;
    }
    try {
      localStorage.setItem(LAST_EMAIL_KEY, trimmed);
    } catch {
      /* ignore */
    }
    setBusy(true);
    setError('');
    try {
      if (method === 'password' && e) {
        const password = String(new FormData(e.currentTarget).get('password'));
        const { error } = await cloud!.auth.signInWithPassword({ email: trimmed, password });
        if (error) setError('Sign-in failed. Check your email and password or use an email code.');
      } else {
        const { error } = await cloud!.auth.signInWithOtp({ email: trimmed, options: { shouldCreateUser: true } });
        if (error) setError(error.message);
        else setSent(true);
      }
    } catch {
      setError('Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { error } = await cloud!.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' });
    setBusy(false);
    if (error) setError(error.message === 'Token has expired or is invalid' ? 'That code is wrong or has expired. Try again or send a new one.' : error.message);
    // on success the session changes and CloudGate moves on
  };

  if (method === 'setup') return <PasswordSetup initialEmail={email} cancel={() => setMethod('password')} />;
  const password = method === 'password';
  return (
    <div className="text-left">
      {!sent ? (
        <form onSubmit={send} className="space-y-3">
          <input className={input} type="email" required readOnly={busy} autoComplete="username" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
          {password && <input className={input} required name="password" type="password" autoComplete="current-password" aria-label="Password" placeholder="Password" />}
          <button type="submit" className={primary} disabled={busy}>{busy ? 'Please wait…' : password ? 'Sign in' : 'Email me a sign-in code'}</button>
          <div className="flex flex-col items-center gap-3 text-sm text-muted-foreground">
            <button type="button" disabled={busy} onClick={() => { setMethod(password ? 'code' : 'password'); setError(''); }}>{password ? 'Use an email code' : 'Use a password'}</button>
            <button type="button" disabled={busy} onClick={() => { setMethod('setup'); setError(''); }}>Set or reset password</button>
          </div>
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-3">
          <p className="text-sm text-muted-foreground">We sent a 6-digit code to <b className="text-foreground">{email}</b>. It works for an hour.</p>
          <input
            className={input + ' text-center font-mono text-lg tracking-[0.4em]'}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            placeholder="••••••"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            aria-label="Sign-in code"
            autoFocus
          />
          <button type="submit" className={primary} disabled={busy || code.length < 6}>{busy ? 'Checking…' : 'Sign in'}</button>
          <div className="flex justify-between text-xs text-muted-foreground">
            <button type="button" disabled={busy} className="hover:text-foreground" onClick={() => { setSent(false); setCode(''); setError(''); }}>Use a different email</button>
            <button type="button" className="hover:text-foreground" onClick={() => send()} disabled={busy}>Send a new code</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      {/* Google is for the install's own Workspace accounts only (its Google app is
          Internal), so it shows only when VITE_TEAM_DOMAIN says whose. */}
      {TEAM_DOMAIN && (
        <>
          <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
          </div>
          <button
            type="button"
            onClick={signInWeb}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-md border bg-background px-4 py-2.5 text-sm font-medium transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            <GoogleMark /> Continue with Google
          </button>
          <p className="mt-1.5 text-center text-xs text-muted-foreground">For @{TEAM_DOMAIN} accounts</p>
        </>
      )}
      <p className="mt-5 text-center text-xs text-muted-foreground">New here? Select Set or reset password and verify the email address on your invitation.</p>
    </div>
  );
}

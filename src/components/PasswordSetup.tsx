import { useState, type FormEvent } from 'react';
import { createClient } from '@supabase/supabase-js';
import { cloud } from '../cloud';

const input = 'w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function PasswordSetup({ initialEmail, cancel }: { initialEmail: string; cancel: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = email.trim();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      if (!sent) {
        const { error } = await cloud!.auth.signInWithOtp({ email: address, options: { shouldCreateUser: true } });
        if (error) throw error;
        setSent(true);
        return;
      }
      const password = String(form.get('password'));
      if (password !== form.get('confirm')) {
        setError('Passwords don’t match.');
        return;
      }
      // Keep the code session private until the password is saved. Otherwise
      // CloudGate would open the app as soon as Supabase verifies the code.
      const { auth } = createClient(import.meta.env.VITE_SUPABASE_URL!, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: crypto.randomUUID() },
      });
      const result = await auth.verifyOtp({ email: address, token: String(form.get('code')).trim(), type: 'email' });
      if (result.error || !result.data.session) {
        setError('That code is invalid or expired. Try again or request a new code.');
        return;
      }
      try {
        const { error } = await auth.updateUser({ password });
        if (error) {
          setSent(false);
          setError(error.message + ' Request a new code to try again.');
          return;
        }
        const { error: loginError } = await cloud!.auth.signInWithPassword({ email: address, password });
        if (loginError) setError('Password saved. Go back and sign in with your new password or an email code.');
      } finally {
        await auth.signOut({ scope: 'local' });
      }
    } catch {
      setError('Couldn’t complete password setup. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-3 text-left text-sm" onSubmit={submit}>
      <h1 className="font-semibold">Set or reset password</h1>
      <label className="block">Email<input className={input} required type="email" autoComplete="username" value={email} readOnly={sent || busy} onChange={e => setEmail(e.target.value)} /></label>
      {sent && (
        <>
          <label className="block">Code from your email<input className={input} name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,8}" autoFocus /></label>
          <label className="block">New password<input className={input} type="password" name="password" autoComplete="new-password" required minLength={12} maxLength={72} /></label>
          <p className="text-xs text-muted-foreground">Use at least 12 characters.</p>
          <label className="block">Confirm password<input className={input} type="password" name="confirm" autoComplete="new-password" required /></label>
        </>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <button type="submit" className="btn primary w-full" disabled={busy}>{busy ? 'Please wait…' : sent ? 'Save password and sign in' : 'Email me a code'}</button>
      <div className="flex justify-between text-xs text-muted-foreground">
        <button type="button" disabled={busy} onClick={cancel}>Back to sign-in</button>
        {sent && <button type="button" disabled={busy} onClick={() => { setSent(false); setError(''); }}>Request a new code</button>}
      </div>
    </form>
  );
}

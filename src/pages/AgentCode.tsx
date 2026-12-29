// /oauth/code: where sign-in sends a person who approved the BuildTrack CLI on a machine without a
// browser (`buildtrack login --no-browser`). It only shows the code from the address for them to
// paste into the terminal, so it works signed in or not and loads none of the company's data
// (main.tsx renders it outside CloudGate).
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { LogoMark } from '../components/LogoMark';

export default function AgentCode() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code') ?? '';
  const error = params.get('error');
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(code).catch(() => {});
    setCopied(true);
  };

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4 text-foreground">
      <main className="w-full max-w-md rounded-xl border bg-card p-8 shadow-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-xl font-semibold tracking-tight">
          <LogoMark className="size-7" />
          BuildTrack
        </div>
        <h1 className="mb-3 text-base font-semibold">Connect the command line</h1>
        {error ? (
          <p className="text-sm text-muted-foreground">
            The connection wasn’t approved: {params.get('error_description') || error}. Run <code className="font-mono text-foreground">buildtrack login</code> again to start over.
          </p>
        ) : code ? (
          <>
            <p className="mb-4 text-sm text-muted-foreground">Paste this code into the terminal where you ran <code className="font-mono text-foreground">buildtrack login</code>.</p>
            <div className="flex gap-2">
              <input
                readOnly
                aria-label="Sign-in code"
                value={code}
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-sm text-foreground"
              />
              <button type="button" onClick={copy} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">This page shows a sign-in code after you approve the BuildTrack CLI. Start with <code className="font-mono text-foreground">buildtrack login --no-browser</code> in your terminal.</p>
        )}
      </main>
    </div>
  );
}

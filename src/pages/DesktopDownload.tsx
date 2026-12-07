// /desktop: standalone public download page for BuildTrack Local Companion installers.
// Rendered outside CloudGate (like /oauth/code) so teammates can click an emailed link
// before signing in, download the right tray helper installer for their OS in one click, and pair with the web app.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Download, ExternalLink, Laptop, Loader2, Mail, Monitor } from 'lucide-react';
import { LogoMark } from '../components/LogoMark';
import { connectLocalCompanion } from '../companion';
import {
  DESKTOP_DOWNLOAD_URL,
  DESKTOP_RELEASES,
  DESKTOP_RELEASES_PAGE,
  fetchLatestDesktopReleases,
  resolveDesktopReleases,
  type DesktopPlatformId,
  type DesktopReleaseItem,
  type ResolvedDesktopReleases,
} from '../desktop-releases';
import { cn } from '@/lib/utils';

export {
  DESKTOP_DOWNLOAD_URL,
  DESKTOP_RELEASES,
  DESKTOP_RELEASES_PAGE,
  type DesktopPlatformId,
  type DesktopReleaseItem,
};

export function useLatestDesktopReleases(): ResolvedDesktopReleases & { loading: boolean } {
  const [state, setState] = useState<ResolvedDesktopReleases & { loading: boolean }>(() => ({
    ...resolveDesktopReleases(null),
    loading: true,
  }));

  useEffect(() => {
    let cancelled = false;
    void fetchLatestDesktopReleases().then((resolved) => {
      if (!cancelled) setState({ ...resolved, loading: false });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}

export function detectDesktopPlatform(): DesktopPlatformId {
  if (typeof navigator === 'undefined') return 'mac-arm64';
  const ua = (navigator.userAgent ?? '').toLowerCase();
  const plat = (navigator.platform ?? '').toLowerCase();
  const combined = `${ua} ${plat}`;
  if (combined.includes('win')) return 'win-x64';
  if (combined.includes('linux') && !combined.includes('android')) return 'linux-appimage';
  if (combined.includes('mac')) {
    return 'mac-arm64';
  }
  return 'mac-arm64';
}

export function buildInstallEmailText(): string {
  return [
    'Subject: Install BuildTrack Local Companion',
    '',
    'Hi team,',
    '',
    'Download BuildTrack Local Companion for your computer here:',
    DESKTOP_DOWNLOAD_URL,
    '',
    '1. Open the link and download the installer for Mac, Windows, or Linux.',
    '2. Launch BuildTrack Companion — it runs quietly in your menu bar / system tray and opens BuildTrack in your regular browser.',
    '3. Open Settings → Local Companion in BuildTrack to connect your email, watch local folders, and sync company skills.',
  ].join('\n');
}

const STEPS = [
  {
    icon: Download,
    title: '1. Download & install',
    text: 'Run the installer for your computer and launch BuildTrack Companion. It lives quietly in your menu bar or system tray.',
  },
  {
    icon: CheckCircle2,
    title: '2. Open in your browser',
    text: 'Launching the companion opens BuildTrack in your regular browser, automatically paired with your computer.',
  },
  {
    icon: Mail,
    title: '3. Connect Email & Local Files',
    text: 'Open Settings → Local Companion to sync your inbox privately on this computer, watch local folders, and connect local AI tools.',
  },
] as const;

export default function DesktopDownload() {
  const detectedId = useMemo(() => detectDesktopPlatform(), []);
  const { releases, version, releaseUrl, loading } = useLatestDesktopReleases();
  const primary = releases.find((r) => r.id === detectedId) ?? releases[0];
  const [fromConnect] = useState(() => {
    if (typeof window === 'undefined') return false;
    const from = new URLSearchParams(window.location.search).get('from');
    return from === 'connect' || from === 'open';
  });
  const [autoStarted, setAutoStarted] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || loading || triggeredRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('download') !== '1') return;
    triggeredRef.current = true;
    params.delete('download');
    const nextSearch = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
    if (!primary.direct) return;
    setAutoStarted(true);
    const a = document.createElement('a');
    a.href = primary.url;
    a.download = primary.filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, [loading, primary.direct, primary.filename, primary.url]);

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4 text-foreground md:p-8">
      <main className="w-full max-w-2xl space-y-6 rounded-xl border bg-card p-6 shadow-sm md:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <LogoMark className="size-7" />
            <span>BuildTrack Local Companion</span>
            {version && (
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-xs font-medium text-muted-foreground">
                v{version}
              </span>
            )}
          </div>
          <a
            href="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Back to BuildTrack <ArrowRight className="size-4" />
          </a>
        </div>

        {fromConnect && (
          <div className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-foreground">
            <div className="font-medium">
              {autoStarted
                ? `BuildTrack Local Companion didn’t respond — downloading ${primary.filename} for you now.`
                : 'BuildTrack Local Companion didn’t respond on this computer.'}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Install or update to the latest version below, then launch BuildTrack Companion so it pairs with your browser.
            </p>
          </div>
        )}

        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            Local email, files, and AI tools — right in your browser
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            BuildTrack Local Companion runs quietly in your menu bar or system tray and pairs with the
            BuildTrack web app, keeping your email credentials, inbox cache, and local files strictly on
            your own computer.
          </p>
        </div>

        <div className="rounded-lg border bg-muted/40 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <Monitor className="size-3.5" /> Recommended for this computer
              </div>
              <div className="text-base font-semibold">{primary.label}</div>
              <div className="font-mono text-xs text-muted-foreground">
                {loading ? 'Checking latest release…' : primary.filename}
              </div>
            </div>
            <a
              href={primary.url}
              download={primary.direct ? primary.filename : undefined}
              target={primary.direct ? undefined : '_blank'}
              rel={primary.direct ? 'noopener' : 'noopener noreferrer'}
              className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground shadow-xs transition-opacity hover:opacity-90"
            >
              {primary.direct ? <Download className="size-4" /> : <ExternalLink className="size-4" />}
              {primary.direct ? `Download for ${primary.shortLabel}` : 'Open latest release'}
            </a>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <span className="flex items-center gap-2">
              <Laptop className="size-3.5" /> All platforms
            </span>
            <a
              href={releaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-normal normal-case tracking-normal text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              GitHub Releases <ExternalLink className="size-3" />
            </a>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {releases.map((rel) => {
              const isPrimary = rel.id === primary.id;
              return (
                <a
                  key={rel.id}
                  href={rel.url}
                  download={rel.direct ? rel.filename : undefined}
                  target={rel.direct ? undefined : '_blank'}
                  rel={rel.direct ? 'noopener' : 'noopener noreferrer'}
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors hover:bg-muted/60',
                    isPrimary && 'border-primary/40 bg-primary/5',
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-foreground">{rel.label}</div>
                    <div className="truncate text-xs text-muted-foreground">{rel.detail}</div>
                  </div>
                  <Download className="size-4 shrink-0 text-muted-foreground" />
                </a>
              );
            })}
          </div>
        </div>

        <div className="space-y-3 border-t pt-5">
          <h2 className="text-sm font-semibold">Getting started</h2>
          <ol className="grid gap-3 sm:grid-cols-3">
            {STEPS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="rounded-lg border bg-background/60 p-3">
                <div className="mb-1.5 flex items-center gap-2 text-sm font-medium text-foreground">
                  <Icon className="size-4 shrink-0 text-primary" />
                  <span>{title}</span>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{text}</p>
              </li>
            ))}
          </ol>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-xs text-muted-foreground">
          <span>macOS users: if Gatekeeper prompts on first launch, right-click BuildTrack and choose Open.</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={connecting}
              onClick={() => {
                setConnecting(true);
                void connectLocalCompanion('/').finally(() => setConnecting(false));
              }}
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4 disabled:opacity-50"
            >
              {connecting && <Loader2 className="size-3 animate-spin" />}
              {connecting ? 'Connecting…' : 'Already installed? Connect Companion'}
            </button>
            <a href="/" className="font-medium text-foreground underline underline-offset-4">
              Open web app
            </a>
          </div>
        </div>
      </main>
    </div>
  );
}

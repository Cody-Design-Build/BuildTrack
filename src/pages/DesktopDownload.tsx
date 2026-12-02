// /desktop: standalone public download page for BuildTrack Desktop installers.
// Rendered outside CloudGate (like /oauth/code) so teammates can click an emailed link
// before signing in, download the right installer for their OS in one click, and get started.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Download, Laptop, Mail, Monitor } from 'lucide-react';
import { LogoMark } from '../components/LogoMark';
import { cn } from '@/lib/utils';

export type DesktopPlatformId =
  | 'mac-arm64'
  | 'mac-x64'
  | 'win-x64'
  | 'linux-appimage'
  | 'linux-deb';

export interface DesktopReleaseItem {
  id: DesktopPlatformId;
  label: string;
  shortLabel: string;
  detail: string;
  filename: string;
  url: string;
}

export const DESKTOP_RELEASE_BASE =
  'https://github.com/Cody-Design-Build/BuildTrack/releases/latest/download/';

export const DESKTOP_DOWNLOAD_URL = 'https://app.buildtrack.run/desktop';

export const DESKTOP_RELEASES: readonly DesktopReleaseItem[] = [
  {
    id: 'mac-arm64',
    label: 'macOS (Apple Silicon)',
    shortLabel: 'Mac (Apple Silicon)',
    detail: 'M1, M2, M3, M4 Macs · .dmg',
    filename: 'BuildTrack-mac-arm64.dmg',
    url: `${DESKTOP_RELEASE_BASE}BuildTrack-mac-arm64.dmg`,
  },
  {
    id: 'mac-x64',
    label: 'macOS (Intel)',
    shortLabel: 'Mac (Intel)',
    detail: 'Older Intel Macs · .dmg',
    filename: 'BuildTrack-mac-x64.dmg',
    url: `${DESKTOP_RELEASE_BASE}BuildTrack-mac-x64.dmg`,
  },
  {
    id: 'win-x64',
    label: 'Windows',
    shortLabel: 'Windows',
    detail: 'Windows 10 / 11 (64-bit) · .exe',
    filename: 'BuildTrack-win-setup.exe',
    url: `${DESKTOP_RELEASE_BASE}BuildTrack-win-setup.exe`,
  },
  {
    id: 'linux-appimage',
    label: 'Linux (AppImage)',
    shortLabel: 'Linux (AppImage)',
    detail: 'Universal 64-bit · .AppImage',
    filename: 'BuildTrack-linux.AppImage',
    url: `${DESKTOP_RELEASE_BASE}BuildTrack-linux.AppImage`,
  },
  {
    id: 'linux-deb',
    label: 'Linux (Debian / Ubuntu)',
    shortLabel: 'Linux (.deb)',
    detail: 'Debian, Ubuntu, Pop!_OS · .deb',
    filename: 'BuildTrack-linux.deb',
    url: `${DESKTOP_RELEASE_BASE}BuildTrack-linux.deb`,
  },
] as const;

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
    'Subject: Install BuildTrack Desktop',
    '',
    'Hi team,',
    '',
    'Download BuildTrack Desktop for your computer here:',
    DESKTOP_DOWNLOAD_URL,
    '',
    '1. Open the link and download the installer for Mac, Windows, or Linux.',
    '2. Sign in with your BuildTrack invite or emailed 6-digit code.',
    '3. Open Settings → Desktop to connect Gmail and turn on your local job mirror.',
  ].join('\n');
}

const STEPS = [
  {
    icon: Download,
    title: '1. Download & install',
    text: 'Run the installer for your computer and open BuildTrack.',
  },
  {
    icon: CheckCircle2,
    title: '2. Sign in with your BuildTrack invite',
    text: 'Use your @company Google account or emailed 6-digit sign-in code.',
  },
  {
    icon: Mail,
    title: '3. Connect Gmail in Settings → Desktop',
    text: 'Sync your inbox privately on this computer, mirror jobs to ~/BuildTrack/, and connect local AI agents.',
  },
] as const;

export default function DesktopDownload() {
  const detectedId = useMemo(() => detectDesktopPlatform(), []);
  const primary = DESKTOP_RELEASES.find((r) => r.id === detectedId) ?? DESKTOP_RELEASES[0];
  const [fromOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('from') === 'open';
  });
  const [autoStarted, setAutoStarted] = useState(false);
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || triggeredRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('download') !== '1') return;
    triggeredRef.current = true;
    setAutoStarted(true);
    params.delete('download');
    const nextSearch = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
    const a = document.createElement('a');
    a.href = primary.url;
    a.download = primary.filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, [primary.filename, primary.url]);

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4 text-foreground md:p-8">
      <main className="w-full max-w-2xl space-y-6 rounded-xl border bg-card p-6 shadow-sm md:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <LogoMark className="size-7" />
            <span>BuildTrack Desktop</span>
          </div>
          <a
            href="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Back to BuildTrack <ArrowRight className="size-4" />
          </a>
        </div>

        {fromOpen && (
          <div className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-foreground">
            <div className="font-medium">
              {autoStarted
                ? `BuildTrack Desktop didn’t open — downloading ${primary.filename} for you now.`
                : 'BuildTrack Desktop didn’t open on this computer.'}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Install or update to the latest version below, then launch BuildTrack to register desktop opening and automatic updates.
            </p>
          </div>
        )}

        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            Your workspace, Gmail triage, and local AI tools in one app
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            BuildTrack Desktop connects to your team’s live BuildTrack data while keeping your Gmail
            tokens, inbox cache, and local job mirror strictly on your own computer.
          </p>
        </div>

        <div className="rounded-lg border bg-muted/40 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <Monitor className="size-3.5" /> Recommended for this computer
              </div>
              <div className="text-base font-semibold">{primary.label}</div>
              <div className="font-mono text-xs text-muted-foreground">{primary.filename}</div>
            </div>
            <a
              href={primary.url}
              className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground shadow-xs transition-opacity hover:opacity-90"
            >
              <Download className="size-4" />
              Download for {primary.shortLabel}
            </a>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <Laptop className="size-3.5" /> All platforms
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {DESKTOP_RELEASES.map((rel) => {
              const isPrimary = rel.id === primary.id;
              return (
                <a
                  key={rel.id}
                  href={rel.url}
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
          <a href="/" className="font-medium text-foreground underline underline-offset-4">
            Open web app
          </a>
        </div>
      </main>
    </div>
  );
}

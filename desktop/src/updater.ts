// In-app Desktop updater backed by GitHub Releases (Cody-Design-Build/BuildTrack).
// Supports 1-click self-replace + relaunch on Linux AppImage, download + launch installer on Windows,
// and download + open DMG / .deb on macOS and non-AppImage Linux (works cleanly without paid signing certs).
import { randomBytes } from 'node:crypto';
import { chmodSync, createWriteStream, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DesktopUpdateInstallMode, DesktopUpdateState } from '../../src/desktop';

export const GITHUB_LATEST_RELEASE_URL =
  'https://api.github.com/repos/Cody-Design-Build/BuildTrack/releases/latest';

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const MAX_REDIRECTS = 6;
const MIN_INSTALLER_BYTES = 1024 * 1024; // 1 MiB sanity check against HTML error pages

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleasePayload {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface PlatformEnv {
  platform: NodeJS.Platform;
  arch: string;
  appImagePath?: string | null;
}

export interface SelectedDesktopAsset {
  assetName: string;
  downloadUrl: string;
  size: number;
  installMode: DesktopUpdateInstallMode;
}

export interface CheckedDesktopUpdate {
  state: DesktopUpdateState;
  downloadUrl: string | null;
}

export function createIdleDesktopUpdateState(currentVersion: string): DesktopUpdateState {
  return {
    phase: 'idle',
    currentVersion,
    latestVersion: null,
    releaseTag: null,
    releaseUrl: null,
    assetName: null,
    installMode: null,
    downloadedBytes: 0,
    totalBytes: 0,
    percent: null,
    downloadedPath: null,
    checkedAt: null,
    error: null,
  };
}

/** Extracts `1.2.3` from tags like `desktop-v1.2.3` or `v1.2.3`. */
export function parseDesktopTagVersion(tag: string | null | undefined): string | null {
  if (typeof tag !== 'string') return null;
  const match = tag.trim().match(/^(?:desktop-)?v?(\d+)\.(\d+)\.(\d+)$/i);
  if (!match) return null;
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

/** Returns >0 if a > b, <0 if a < b, 0 if equal. */
export function compareSemver(a: string, b: string): number {
  const pa = parseDesktopTagVersion(a);
  const pb = parseDesktopTagVersion(b);
  if (!pa || !pb) return 0;
  const [a1, a2, a3] = pa.split('.').map(Number);
  const [b1, b2, b3] = pb.split('.').map(Number);
  if (a1 !== b1) return a1 - b1;
  if (a2 !== b2) return a2 - b2;
  return a3 - b3;
}

export function isTrustedDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return TRUSTED_DOWNLOAD_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

function matchPlatformAsset(
  assets: readonly GitHubReleaseAsset[],
  suffix: string,
): GitHubReleaseAsset | null {
  const escapedSuffix = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const versionedRe = new RegExp(`^BuildTrack-\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?-${escapedSuffix}$`, 'i');
  const legacyRe = new RegExp(`^BuildTrack-${escapedSuffix}$`, 'i');
  const trusted = assets.filter((a) => isTrustedDownloadUrl(a.browser_download_url));
  return trusted.find((a) => versionedRe.test(a.name)) ?? trusted.find((a) => legacyRe.test(a.name)) ?? null;
}

export function selectAssetForPlatform(
  assets: readonly GitHubReleaseAsset[],
  env: PlatformEnv,
): SelectedDesktopAsset | null {
  let wantedSuffix: string | null = null;
  let installMode: DesktopUpdateInstallMode = 'download-and-open';

  if (env.platform === 'linux') {
    if (env.appImagePath && env.appImagePath.trim().length > 0) {
      wantedSuffix = 'linux.AppImage';
      installMode = 'self-replace';
    } else {
      wantedSuffix = 'linux.deb';
      installMode = 'download-and-open';
    }
  } else if (env.platform === 'win32') {
    wantedSuffix = 'win-setup.exe';
    installMode = 'download-and-run';
  } else if (env.platform === 'darwin') {
    wantedSuffix = env.arch === 'arm64' ? 'mac-arm64.dmg' : 'mac-x64.dmg';
    installMode = 'download-and-open';
  }

  if (!wantedSuffix) return null;
  const match = matchPlatformAsset(assets, wantedSuffix);
  if (!match) return null;
  return {
    assetName: match.name,
    downloadUrl: match.browser_download_url,
    size: typeof match.size === 'number' && Number.isFinite(match.size) && match.size > 0 ? match.size : 0,
    installMode,
  };
}

export async function checkForDesktopUpdate(opts: {
  currentVersion: string;
  env: PlatformEnv;
  releaseApiUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<CheckedDesktopUpdate> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const checkedAt = new Date().toISOString();
  const base = createIdleDesktopUpdateState(opts.currentVersion);

  const res = await fetchFn(opts.releaseApiUrl ?? GITHUB_LATEST_RELEASE_URL, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `BuildTrack-Desktop/${opts.currentVersion}`,
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Could not check for Desktop updates (HTTP ${res.status}).`);
  }

  const release = (await res.json()) as GitHubReleasePayload;
  const releaseTag = typeof release.tag_name === 'string' ? release.tag_name.trim() : null;
  const latestVersion = parseDesktopTagVersion(releaseTag);
  const releaseUrl =
    typeof release.html_url === 'string' && isTrustedDownloadUrl(release.html_url)
      ? release.html_url
      : null;

  if (!latestVersion || release.draft || release.prerelease) {
    return {
      state: { ...base, phase: 'up-to-date', checkedAt },
      downloadUrl: null,
    };
  }

  const isNewer = compareSemver(latestVersion, opts.currentVersion) > 0;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const selected = selectAssetForPlatform(assets, opts.env);

  if (!isNewer || !selected) {
    return {
      state: {
        ...base,
        phase: 'up-to-date',
        latestVersion,
        releaseTag,
        releaseUrl,
        assetName: selected?.assetName ?? null,
        installMode: selected?.installMode ?? null,
        totalBytes: selected?.size ?? 0,
        checkedAt,
      },
      downloadUrl: selected?.downloadUrl ?? null,
    };
  }

  return {
    state: {
      ...base,
      phase: 'available',
      latestVersion,
      releaseTag,
      releaseUrl,
      assetName: selected.assetName,
      installMode: selected.installMode,
      totalBytes: selected.size,
      checkedAt,
    },
    downloadUrl: selected.downloadUrl,
  };
}

export async function downloadReleaseAsset(opts: {
  url: string;
  destPath: string;
  expectedBytes?: number;
  executable?: boolean;
  minBytes?: number;
  fetchImpl?: typeof fetch;
  validateUrl?: (url: string) => boolean;
  onProgress?: (downloadedBytes: number, totalBytes: number, percent: number | null) => void;
}): Promise<{ destPath: string; bytes: number }> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const urlValidator = opts.validateUrl ?? isTrustedDownloadUrl;
  const minBytes = opts.minBytes ?? MIN_INSTALLER_BYTES;

  let currentUrl = opts.url;
  let response: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!urlValidator(currentUrl)) {
      throw new Error(`Refused untrusted update download URL: ${currentUrl}`);
    }
    const res = await fetchFn(currentUrl, {
      redirect: 'manual',
      headers: { 'User-Agent': 'BuildTrack-Desktop-Updater' },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`Redirect response (${res.status}) missing Location header.`);
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    if (!res.ok) {
      throw new Error(`Update download failed (HTTP ${res.status}).`);
    }
    response = res;
    break;
  }
  if (!response || !response.body) {
    throw new Error('Update download failed: empty response stream or too many redirects.');
  }

  const headerLen = Number(response.headers.get('content-length') ?? '0');
  const totalBytes =
    Number.isFinite(headerLen) && headerLen > 0
      ? headerLen
      : opts.expectedBytes && opts.expectedBytes > 0
        ? opts.expectedBytes
        : 0;

  const resolvedDest = resolve(opts.destPath);
  mkdirSync(dirname(resolvedDest), { recursive: true });
  const tmpPath = `${resolvedDest}.download-${process.pid}-${randomBytes(4).toString('hex')}`;

  let downloadedBytes = 0;
  try {
    const out = createWriteStream(tmpPath, { mode: opts.executable ? 0o755 : 0o644 });
    const reader = response.body.getReader();

    const writeChunk = (chunk: Uint8Array): Promise<void> =>
      new Promise((res, rej) => {
        if (!out.write(chunk)) {
          out.once('drain', res);
          out.once('error', rej);
        } else {
          res();
        }
      });

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          await writeChunk(value);
          downloadedBytes += value.byteLength;
          const pct = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null;
          opts.onProgress?.(downloadedBytes, totalBytes, pct);
        }
      }
      await new Promise<void>((res, rej) => {
        out.end(() => res());
        out.once('error', rej);
      });
    } catch (err) {
      out.destroy();
      throw err;
    }

    const actualSize = statSync(tmpPath).size;
    if (actualSize < minBytes) {
      throw new Error(`Downloaded update file is unexpectedly small (${actualSize} bytes).`);
    }
    if (totalBytes > 0 && actualSize !== totalBytes) {
      throw new Error(`Downloaded update was truncated (${actualSize} of ${totalBytes} bytes).`);
    }

    if (opts.executable && process.platform !== 'win32') {
      chmodSync(tmpPath, 0o755);
    }
    renameSync(tmpPath, resolvedDest);
    if (opts.executable && process.platform !== 'win32') {
      chmodSync(resolvedDest, 0o755);
    }
    return { destPath: resolvedDest, bytes: actualSize };
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

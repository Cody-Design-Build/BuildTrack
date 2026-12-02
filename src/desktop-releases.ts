// Shared Desktop installer platform metadata and GitHub Releases resolver.
// Pure TypeScript (no React/DOM) so both the web UI and unit tests can import it.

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
  suffix: string;
  filename: string;
  url: string;
  /** True when `url` points directly to a resolved GitHub Release asset binary. */
  direct: boolean;
}

export interface DesktopReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

export interface DesktopReleasePayload {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: DesktopReleaseAsset[];
}

export interface ResolvedDesktopReleases {
  version: string | null;
  releaseTag: string | null;
  releaseUrl: string;
  releases: DesktopReleaseItem[];
}

export const DESKTOP_RELEASES_PAGE =
  'https://github.com/Cody-Design-Build/BuildTrack/releases/latest';

export const DESKTOP_RELEASES_API =
  'https://api.github.com/repos/Cody-Design-Build/BuildTrack/releases/latest';

export const DESKTOP_DOWNLOAD_URL = 'https://app.buildtrack.run/desktop';

const TRUSTED_RELEASE_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

interface PlatformSpec {
  id: DesktopPlatformId;
  label: string;
  shortLabel: string;
  detail: string;
  suffix: string;
}

const PLATFORM_SPECS: readonly PlatformSpec[] = [
  {
    id: 'mac-arm64',
    label: 'macOS (Apple Silicon)',
    shortLabel: 'Mac (Apple Silicon)',
    detail: 'M1, M2, M3, M4 Macs · .dmg',
    suffix: 'mac-arm64.dmg',
  },
  {
    id: 'mac-x64',
    label: 'macOS (Intel)',
    shortLabel: 'Mac (Intel)',
    detail: 'Older Intel Macs · .dmg',
    suffix: 'mac-x64.dmg',
  },
  {
    id: 'win-x64',
    label: 'Windows',
    shortLabel: 'Windows',
    detail: 'Windows 10 / 11 (64-bit) · .exe',
    suffix: 'win-setup.exe',
  },
  {
    id: 'linux-appimage',
    label: 'Linux (AppImage)',
    shortLabel: 'Linux (AppImage)',
    detail: 'Universal 64-bit · .AppImage',
    suffix: 'linux.AppImage',
  },
  {
    id: 'linux-deb',
    label: 'Linux (Debian / Ubuntu)',
    shortLabel: 'Linux (.deb)',
    detail: 'Debian, Ubuntu, Pop!_OS · .deb',
    suffix: 'linux.deb',
  },
] as const;

export const DESKTOP_RELEASES: readonly DesktopReleaseItem[] = PLATFORM_SPECS.map((spec) => ({
  ...spec,
  filename: `BuildTrack-${spec.suffix}`,
  url: DESKTOP_RELEASES_PAGE,
  direct: false,
}));

function isTrustedReleaseUrl(rawUrl: string | undefined): rawUrl is string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return TRUSTED_RELEASE_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

export function parseReleaseVersion(tag: string | null | undefined): string | null {
  if (typeof tag !== 'string') return null;
  const match = tag.trim().match(/^(?:desktop-)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/i);
  return match ? match[1] : null;
}

function matchAssetBySuffix(
  assets: readonly DesktopReleaseAsset[],
  suffix: string,
): { name: string; url: string } | null {
  const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const versionedRe = new RegExp(`^BuildTrack-\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?-${escaped}$`, 'i');
  const legacyRe = new RegExp(`^BuildTrack-${escaped}$`, 'i');

  const valid = assets.filter(
    (a): a is { name: string; browser_download_url: string } =>
      typeof a.name === 'string' && isTrustedReleaseUrl(a.browser_download_url),
  );
  const hit = valid.find((a) => versionedRe.test(a.name)) ?? valid.find((a) => legacyRe.test(a.name));
  return hit ? { name: hit.name, url: hit.browser_download_url } : null;
}

export function resolveDesktopReleases(payload: DesktopReleasePayload | null | undefined): ResolvedDesktopReleases {
  const fallbackReleaseUrl =
    payload && isTrustedReleaseUrl(payload.html_url) ? payload.html_url : DESKTOP_RELEASES_PAGE;

  if (!payload || payload.draft || payload.prerelease) {
    return {
      version: null,
      releaseTag: null,
      releaseUrl: DESKTOP_RELEASES_PAGE,
      releases: DESKTOP_RELEASES.map((item) => ({ ...item })),
    };
  }

  const releaseTag = typeof payload.tag_name === 'string' && payload.tag_name.trim() ? payload.tag_name.trim() : null;
  const version = parseReleaseVersion(releaseTag);
  const assets = Array.isArray(payload.assets) ? payload.assets : [];

  const releases: DesktopReleaseItem[] = PLATFORM_SPECS.map((spec) => {
    const matched = matchAssetBySuffix(assets, spec.suffix);
    if (matched) {
      return {
        ...spec,
        filename: matched.name,
        url: matched.url,
        direct: true,
      };
    }
    return {
      ...spec,
      filename: version ? `BuildTrack-${version}-${spec.suffix}` : `BuildTrack-${spec.suffix}`,
      url: fallbackReleaseUrl,
      direct: false,
    };
  });

  return {
    version,
    releaseTag,
    releaseUrl: fallbackReleaseUrl,
    releases,
  };
}

let cachedPromise: Promise<ResolvedDesktopReleases> | null = null;

export function fetchLatestDesktopReleases(
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
): Promise<ResolvedDesktopReleases> {
  if (!bypassCache && cachedPromise) return cachedPromise;
  const run = (async (): Promise<ResolvedDesktopReleases> => {
    try {
      const res = await fetchImpl(DESKTOP_RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) return resolveDesktopReleases(null);
      const payload = (await res.json()) as DesktopReleasePayload;
      return resolveDesktopReleases(payload);
    } catch {
      return resolveDesktopReleases(null);
    }
  })();
  if (!bypassCache) cachedPromise = run;
  return run;
}

// Tests BuildTrack Local Companion's in-app GitHub Releases updater (desktop/src/updater.ts)
// and IPC handlers (desktop/src/ipc.ts).
// Run with `node scripts/agent-test.mjs scripts/desktop-updater.test.ts`.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers } from '../desktop/src/ipc';
import {
  checkForDesktopUpdate,
  compareSemver,
  downloadReleaseAsset,
  isTrustedDownloadUrl,
  parseDesktopTagVersion,
  selectAssetForPlatform,
  type GitHubReleaseAsset,
} from '../desktop/src/updater';
import {
  DESKTOP_RELEASES_PAGE,
  resolveDesktopReleases,
} from '../src/desktop-releases';

let passed = 0;
let failed = 0;

function check(cond: unknown, label: string, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`✓ ${label}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

async function checkRejects(fn: () => Promise<unknown>, label: string): Promise<void> {
  try {
    await fn();
    check(false, label, 'expected rejection but resolved');
  } catch {
    check(true, label);
  }
}

const SAMPLE_ASSETS: GitHubReleaseAsset[] = [
  { name: 'BuildTrack-linux.AppImage', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-linux.AppImage', size: 116_000_000 },
  { name: 'BuildTrack-linux.deb', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-linux.deb', size: 92_000_000 },
  { name: 'BuildTrack-win-setup.exe', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-win-setup.exe', size: 95_000_000 },
  { name: 'BuildTrack-mac-arm64.dmg', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-mac-arm64.dmg', size: 111_000_000 },
  { name: 'BuildTrack-mac-x64.dmg', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-mac-x64.dmg', size: 115_000_000 },
];

const tmpDir = mkdtempSync(join(tmpdir(), 'bt-updater-test-'));

try {
  // 1. Tag parsing & semver comparison
  check(parseDesktopTagVersion('desktop-v1.3.0') === '1.3.0', 'parses desktop-v1.3.0');
  check(parseDesktopTagVersion('v1.2.1') === '1.2.1', 'parses v1.2.1');
  check(parseDesktopTagVersion('1.0.0') === '1.0.0', 'parses bare 1.0.0');
  check(parseDesktopTagVersion('not-a-tag') === null, 'rejects invalid tag');
  check(compareSemver('1.3.0', '1.2.1') > 0, '1.3.0 > 1.2.1');
  check(compareSemver('1.2.1', '1.2.1') === 0, '1.2.1 == 1.2.1');
  check(compareSemver('1.2.0', '1.2.1') < 0, '1.2.0 < 1.2.1');

  // 2. Trusted URL validation
  check(isTrustedDownloadUrl('https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-linux.AppImage'), 'allows github.com HTTPS');
  check(isTrustedDownloadUrl('https://release-assets.githubusercontent.com/github-production-release-asset/123'), 'allows githubusercontent.com HTTPS');
  check(!isTrustedDownloadUrl('http://github.com/foo'), 'blocks non-HTTPS');
  check(!isTrustedDownloadUrl('https://evil.example.com/BuildTrack-linux.AppImage'), 'blocks untrusted host');

  // 3. Platform asset selection
  const linuxAppImage = selectAssetForPlatform(SAMPLE_ASSETS, { platform: 'linux', arch: 'x64', appImagePath: '/home/user/BuildTrack-linux.AppImage' });
  check(linuxAppImage?.assetName === 'BuildTrack-linux.AppImage' && linuxAppImage.installMode === 'self-replace', 'selects AppImage self-replace when APPIMAGE is set');

  const linuxDeb = selectAssetForPlatform(SAMPLE_ASSETS, { platform: 'linux', arch: 'x64', appImagePath: '' });
  check(linuxDeb?.assetName === 'BuildTrack-linux.deb' && linuxDeb.installMode === 'download-and-open', 'selects .deb download-and-open without APPIMAGE');

  const winAsset = selectAssetForPlatform(SAMPLE_ASSETS, { platform: 'win32', arch: 'x64' });
  check(winAsset?.assetName === 'BuildTrack-win-setup.exe' && winAsset.installMode === 'download-and-run', 'selects Windows setup exe download-and-run');

  const macArm = selectAssetForPlatform(SAMPLE_ASSETS, { platform: 'darwin', arch: 'arm64' });
  check(macArm?.assetName === 'BuildTrack-mac-arm64.dmg' && macArm.installMode === 'download-and-open', 'selects macOS arm64 dmg');

  const macX64 = selectAssetForPlatform(SAMPLE_ASSETS, { platform: 'darwin', arch: 'x64' });
  check(macX64?.assetName === 'BuildTrack-mac-x64.dmg' && macX64.installMode === 'download-and-open', 'selects macOS x64 dmg');

  // 3b. Versioned installer asset matching + preference over legacy unversioned names
  const VERSIONED_ASSETS: GitHubReleaseAsset[] = [
    { name: 'BuildTrack-1.5.0-linux.AppImage', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.5.0/BuildTrack-1.5.0-linux.AppImage', size: 117_000_000 },
    { name: 'BuildTrack-1.5.0-linux.deb', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.5.0/BuildTrack-1.5.0-linux.deb', size: 93_000_000 },
    { name: 'BuildTrack-1.5.0-win-setup.exe', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.5.0/BuildTrack-1.5.0-win-setup.exe', size: 96_000_000 },
    { name: 'BuildTrack-1.5.0-mac-arm64.dmg', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.5.0/BuildTrack-1.5.0-mac-arm64.dmg', size: 112_000_000 },
    { name: 'BuildTrack-1.5.0-mac-x64.dmg', browser_download_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.5.0/BuildTrack-1.5.0-mac-x64.dmg', size: 116_000_000 },
  ];
  const vAppImage = selectAssetForPlatform(VERSIONED_ASSETS, { platform: 'linux', arch: 'x64', appImagePath: '/opt/BuildTrack.AppImage' });
  check(vAppImage?.assetName === 'BuildTrack-1.5.0-linux.AppImage' && vAppImage.installMode === 'self-replace', 'matches versioned AppImage asset');
  const vDeb = selectAssetForPlatform(VERSIONED_ASSETS, { platform: 'linux', arch: 'x64', appImagePath: '' });
  check(vDeb?.assetName === 'BuildTrack-1.5.0-linux.deb', 'matches versioned .deb asset');
  const vWin = selectAssetForPlatform(VERSIONED_ASSETS, { platform: 'win32', arch: 'x64' });
  check(vWin?.assetName === 'BuildTrack-1.5.0-win-setup.exe', 'matches versioned Windows installer');
  const vMacArm = selectAssetForPlatform(VERSIONED_ASSETS, { platform: 'darwin', arch: 'arm64' });
  check(vMacArm?.assetName === 'BuildTrack-1.5.0-mac-arm64.dmg', 'matches versioned macOS arm64 dmg');
  const mixedPreferred = selectAssetForPlatform([...SAMPLE_ASSETS, ...VERSIONED_ASSETS], { platform: 'linux', arch: 'x64', appImagePath: '/opt/BuildTrack.AppImage' });
  check(mixedPreferred?.assetName === 'BuildTrack-1.5.0-linux.AppImage', 'prefers versioned asset when both legacy and versioned exist');

  // 3c. Web download page resolver (src/desktop-releases.ts)
  const resolvedVersioned = resolveDesktopReleases({
    tag_name: 'desktop-v1.5.0',
    html_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/tag/desktop-v1.5.0',
    assets: VERSIONED_ASSETS,
  });
  check(resolvedVersioned.version === '1.5.0', 'resolveDesktopReleases parses version from tag_name');
  check(
    resolvedVersioned.releases.every((r) => r.direct && r.filename.startsWith('BuildTrack-1.5.0-')),
    'resolveDesktopReleases resolves all 5 versioned direct asset URLs',
  );
  const resolvedLegacy = resolveDesktopReleases({
    tag_name: 'desktop-v1.4.2',
    html_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/tag/desktop-v1.4.2',
    assets: SAMPLE_ASSETS,
  });
  check(
    resolvedLegacy.version === '1.4.2' && resolvedLegacy.releases.every((r) => r.direct),
    'resolveDesktopReleases stays backwards-compatible with legacy unversioned assets',
  );
  const resolvedFallback = resolveDesktopReleases(null);
  check(
    resolvedFallback.version === null && resolvedFallback.releases.every((r) => !r.direct && r.url === DESKTOP_RELEASES_PAGE),
    'resolveDesktopReleases falls back cleanly to GitHub Releases page when unavailable',
  );
  const resolvedUntrusted = resolveDesktopReleases({
    tag_name: 'desktop-v1.5.0',
    html_url: 'https://evil.example.com/release',
    assets: [{ name: 'BuildTrack-1.5.0-linux.AppImage', browser_download_url: 'https://evil.example.com/bad.AppImage' }],
  });
  check(
    resolvedUntrusted.releaseUrl === DESKTOP_RELEASES_PAGE && resolvedUntrusted.releases.every((r) => !r.direct),
    'resolveDesktopReleases rejects untrusted release and asset URLs',
  );

  // 4. checkForDesktopUpdate available vs up-to-date vs draft
  const fakeReleaseFetch = (payload: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;

  const avail = await checkForDesktopUpdate({
    currentVersion: '1.2.1',
    env: { platform: 'linux', arch: 'x64', appImagePath: '/opt/BuildTrack.AppImage' },
    fetchImpl: fakeReleaseFetch({
      tag_name: 'desktop-v1.3.0',
      html_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/tag/desktop-v1.3.0',
      draft: false,
      prerelease: false,
      assets: SAMPLE_ASSETS,
    }),
  });
  check(avail.state.phase === 'available' && avail.state.latestVersion === '1.3.0' && avail.downloadUrl !== null, 'detects available update when latest > current');

  const upToDate = await checkForDesktopUpdate({
    currentVersion: '1.3.0',
    env: { platform: 'linux', arch: 'x64', appImagePath: '/opt/BuildTrack.AppImage' },
    fetchImpl: fakeReleaseFetch({
      tag_name: 'desktop-v1.3.0',
      html_url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/tag/desktop-v1.3.0',
      assets: SAMPLE_ASSETS,
    }),
  });
  check(upToDate.state.phase === 'up-to-date', 'reports up-to-date when versions match');

  const draft = await checkForDesktopUpdate({
    currentVersion: '1.0.0',
    env: { platform: 'linux', arch: 'x64', appImagePath: '/opt/BuildTrack.AppImage' },
    fetchImpl: fakeReleaseFetch({
      tag_name: 'desktop-v2.0.0',
      draft: true,
      assets: SAMPLE_ASSETS,
    }),
  });
  check(draft.state.phase === 'up-to-date', 'ignores draft releases');

  // 5. downloadReleaseAsset: redirect, progress, atomic replace, executable chmod
  const destAppImage = join(tmpDir, 'BuildTrack-linux.AppImage');
  writeFileSync(destAppImage, 'old-binary');
  const payload = Buffer.from('A'.repeat(4096) + 'B'.repeat(4096));
  const progressEvents: number[] = [];

  const mockDownloadFetch: typeof fetch = async (input) => {
    const u = String(input);
    if (u.startsWith('https://github.com/')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://objects.githubusercontent.com/asset/binary' },
      });
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload.subarray(0, 4096));
        controller.enqueue(payload.subarray(4096));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-length': String(payload.length) },
    });
  };

  const downloaded = await downloadReleaseAsset({
    url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-linux.AppImage',
    destPath: destAppImage,
    executable: true,
    minBytes: 1024,
    fetchImpl: mockDownloadFetch,
    onProgress: (_d, _t, pct) => { if (pct !== null) progressEvents.push(pct); },
  });
  check(downloaded.bytes === payload.length, 'downloads full payload across GitHub redirect');
  check(readFileSync(destAppImage).equals(payload), 'atomically replaces existing AppImage');
  check(progressEvents.includes(50) && progressEvents.includes(100), `reports incremental download progress (${progressEvents.join(',')})`);
  if (process.platform !== 'win32') {
    const mode = statSync(destAppImage).mode & 0o777;
    check(mode === 0o755, `sets executable mode 0755 on AppImage (got ${mode.toString(8)})`);
  }

  // Rejects untrusted redirect hop and preserves existing file
  await checkRejects(
    () =>
      downloadReleaseAsset({
        url: 'https://github.com/Cody-Design-Build/BuildTrack/releases/download/desktop-v1.3.0/BuildTrack-linux.AppImage',
        destPath: destAppImage,
        minBytes: 1024,
        fetchImpl: (async () =>
          new Response(null, { status: 302, headers: { location: 'https://evil.example.com/bad' } })) as typeof fetch,
      }),
    'rejects redirect to untrusted host',
  );
  check(readFileSync(destAppImage).equals(payload), 'failed download leaves existing binary intact');

  // Rejects truncated download
  await checkRejects(
    () =>
      downloadReleaseAsset({
        url: 'https://objects.githubusercontent.com/asset/truncated',
        destPath: join(tmpDir, 'truncated.bin'),
        minBytes: 10,
        fetchImpl: (async () =>
          new Response(Buffer.from('short'), { status: 200, headers: { 'content-length': '5000' } })) as typeof fetch,
      }),
    'rejects truncated download when size != Content-Length',
  );
  check(!existsSync(join(tmpDir, 'truncated.bin')), 'truncated download cleans up temp file');

  // 6. IPC handler delegation
  const localDb = openLocalDb(join(tmpDir, 'local.db'));
  let checked = 0;
  let installed = 0;
  const handlers = createIpcHandlers(
    localDb,
    { version: '1.3.0', dbPath: join(tmpDir, 'local.db') },
    {
      onGetDesktopUpdateState: () => avail.state,
      onCheckDesktopUpdate: async () => { checked++; return avail.state; },
      onInstallDesktopUpdate: async () => { installed++; return { ...avail.state, phase: 'installing' }; },
    },
  );
  check((await handlers.getDesktopUpdateState()).latestVersion === '1.3.0', 'IPC getDesktopUpdateState delegates');
  await handlers.checkDesktopUpdate();
  const inst = await handlers.installDesktopUpdate();
  check(checked === 1 && installed === 1 && inst.phase === 'installing', 'IPC checkDesktopUpdate and installDesktopUpdate delegate');
  localDb.close();
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

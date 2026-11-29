// Where Dropbox sends people back after they allow BuildTrack (the redirect address registered in
// the Dropbox app). The app's sign-in lives in the browser's storage, so this request carries none:
// it reads no data, holds no secret and sets no cookie. It only sends the browser on to the app's
// own page /files/connected with Dropbox's `code`, `state` and `error`, and that page finishes
// connecting with the person's token. vite.config.ts does the same in development.

/** The app page to send a request to this address on to: always this site's /files/connected, carrying only code, state and error. */
export function onward(url) {
  const from = new URL(url);
  const to = new URL('/files/connected', from.origin);
  for (const name of ['code', 'state', 'error']) {
    const value = from.searchParams.get(name);
    if (value) to.searchParams.set(name, value.slice(0, 2000));
  }
  return to.toString();
}

export const GET = (request) =>
  new Response(null, { status: 302, headers: { location: onward(request.url), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });

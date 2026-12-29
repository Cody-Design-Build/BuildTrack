export function companyProvider(value: unknown) {
  if (typeof value !== 'string') return;
  const id = /^custom:([a-z0-9][a-z0-9:-]{0,42})$/.exec(value)?.[1];
  return id ? `custom:${id}` as const : undefined;
}

export function companyReturn(href: string) {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const callback = ['code', 'error', 'error_code', 'error_description', 'access_token'].some(
    (key) => url.searchParams.has(key) || hash.has(key),
  );
  for (const key of ['code', 'error', 'error_description', 'error_code', 'state', 'access_token', 'refresh_token']) {
    url.searchParams.delete(key);
  }
  url.hash = '';
  return { callback, redirectTo: url.href };
}

export function workspaceOrigin(configured: string | undefined) {
  if (!configured) return;
  try {
    const url = new URL(configured);
    if (url.protocol === 'https:' && url.href === url.origin + '/') return url.origin;
  } catch {
    return undefined;
  }
}

import { randomBytes } from "node:crypto";

type Config = { company: string; url: string; key: string };
type Session = {
  id: string;
  email: string;
  token: string;
  until: number;
  checked: number;
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function identities(config: Config, send: typeof fetch = fetch) {
  if (
    !uuid.test(config.company) ||
    new URL(config.url).protocol !== "https:" ||
    !config.key
  )
    throw Error("Invalid Supabase configuration");
  const sessions = new Map<string, Session>();
  async function api(
    token: string,
    path: string,
    method: "GET" | "POST" = "POST",
  ) {
    const response = await send(config.url + path, {
      method,
      body: method === "GET" ? undefined : "{}",
      headers: {
        apikey: config.key,
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if ([401, 403].includes(response.status)) return null;
    if (!response.ok) throw Error("Account service unavailable");
    return response.json();
  }
  async function allowed(s: Session) {
    const rows = await api(s.token, "/rest/v1/rpc/workspace_access");
    return (
      Array.isArray(rows) &&
      rows.some((r) => r.user_id === s.id && r.company_id === config.company)
    );
  }
  function current(sid: string) {
    const s = sessions.get(sid);
    if (s && s.until > Date.now()) return s;
    sessions.delete(sid);
  }
  async function verify(sid: string, cached = false) {
    const s = current(sid);
    if (!s) return;
    if (!cached || Date.now() - s.checked > 10000) {
      if (!(await allowed(s))) {
        sessions.delete(sid);
        return;
      }
      s.checked = Date.now();
    }
    return current(sid);
  }
  function lookup(id: string) {
    for (const [sid, s] of sessions) if (s.id === id && current(sid)) return s;
  }
  return {
    async open(token: string, company: string) {
      if (!token || company !== config.company) return;
      const u = await api(token, "/auth/v1/user", "GET");
      if (
        !u?.email_confirmed_at ||
        typeof u.email !== "string" ||
        !uuid.test(u.id)
      )
        return;
      const session: Session = {
        id: u.id,
        email: u.email,
        token,
        until: Date.now() + 3600000,
        checked: Date.now(),
      };
      if (!(await allowed(session))) return;
      const sid = randomBytes(32).toString("hex");
      sessions.set(sid, session);
      return sid;
    },
    async canManageCatalog(sid: string) {
      const session = await verify(sid);
      if (!session) return false;
      const rows = await api(
        session.token,
        "/rest/v1/company_members?select=company_id,user_id,role,workspace_enabled" +
          "&company_id=eq." +
          config.company +
          "&user_id=eq." +
          session.id,
        "GET",
      );
      if (!Array.isArray(rows) || rows.length !== 1 || current(sid) !== session)
        return false;
      const row = rows[0];
      return (
        row?.company_id === config.company &&
        row.user_id === session.id &&
        row.workspace_enabled === true &&
        (row.role === "admin" || row.role === "owner")
      );
    },
    current,
    verify,
    logout: (sid: string) => sessions.delete(sid),
    active: (id: string) => !!lookup(id),
    async credential(id: string) {
      const s = lookup(id);
      if (!s || !(await allowed(s)) || !lookup(id))
        throw Error("Access unavailable");
      return { token: s.token, email: s.email, company: config.company };
    },
    async sweep() {
      await Promise.allSettled(
        [...sessions.keys()].map(async (sid) => {
          try {
            await verify(sid, true);
          } catch {
            const s = current(sid);
            if (s && Date.now() - s.checked > 60000) sessions.delete(sid);
          }
        }),
      );
    },
  };
}

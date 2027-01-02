import { randomBytes } from "node:crypto";

type Config = { company: string; url: string; key: string };
type Session = {
  id: string;
  email: string;
  token: string;
  delegated: boolean;
  restricted?: boolean;
  client: string;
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
    body: object = {},
  ) {
    const response = await send(config.url + path, {
      method,
      body: method === "GET" ? undefined : JSON.stringify(body),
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
    const rows = await api(
      s.token,
      s.delegated && s.client !== "BuildTrack"
        ? "/rest/v1/rpc/agent_delegation_access"
        : "/rest/v1/rpc/workspace_access",
    );
    if (!Array.isArray(rows)) return false;
    const full = rows.some((r) => r.user_id === s.id && r.company_id === config.company);
    // Never upgrade or downgrade an open session across enforcement changes.
    const restricted = !full;
    if (s.restricted !== undefined && s.restricted !== restricted) return false;
    s.restricted = restricted;
    if (full || s.delegated) return full;
    const scoped = await api(s.token, "/rest/v1/rpc/restricted_workspace_access");
    return Array.isArray(scoped) && scoped.some((r) =>
      r.user_id === s.id && r.company_id === config.company && r.chat === true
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
    async open(token: string, company: string, delegated = false) {
      if (!token || company !== config.company) return;
      if (delegated) {
        for (const [sid, s] of sessions)
          if (s.delegated && s.token === token && (await verify(sid, true)))
            return sid;
      }
      const u = await api(token, "/auth/v1/user", "GET");
      if (
        !u?.email_confirmed_at ||
        typeof u.email !== "string" ||
        !uuid.test(u.id)
      )
        return;
      // Supabase verified the bearer above. An OAuth client may submit work
      // but must never exchange its token for a browser approval cookie.
      let client = "BuildTrack";
      let until = Date.now() + 3600000;
      if (token.includes(".")) {
        const claims = JSON.parse(
          Buffer.from(token.split(".")[1], "base64url").toString(),
        );
        if (claims.sub !== u.id || (!delegated && claims.client_id)) return;
        if (typeof claims.client_id === "string" && claims.client_id)
          client = claims.client_id;
        if (typeof claims.exp === "number")
          until = Math.min(until, claims.exp * 1000);
        if (until <= Date.now()) return;
      }
      const session: Session = {
        client,
        delegated,
        id: u.id,
        email: u.email,
        token,
        until,
        checked: Date.now(),
      };
      if (!(await allowed(session))) return;
      const sid = randomBytes(32).toString("hex");
      sessions.set(sid, session);
      return sid;
    },
    async surfaceEnabled(sid: string, requested: unknown) {
      const session = current(sid);
      if (requested !== true || !session || session.delegated || session.restricted) return false;
      const user = await api(session.token, "/auth/v1/user", "GET");
      return current(sid) === session && user?.id === session.id &&
        user.app_metadata?.surface_company === config.company;
    },
    async managerFor(id: string) {
      for (const [sid, s] of sessions) {
        if (s.id === id && !s.delegated && current(sid))
          return this.canManageCatalog(sid);
      }
      return false;
    },
    async canManageCatalog(sid: string) {
      const session = await verify(sid);
      if (!session || session.restricted) return false;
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
    async credential(id: string, sid?: string) {
      const s = sid ? current(sid) : lookup(id);
      if (
        !s ||
        s.id !== id ||
        !(await allowed(s)) ||
        (sid ? current(sid) !== s : !lookup(id))
      )
        throw Error("Access unavailable");
      return { token: s.token, email: s.email, company: config.company, restricted: s.restricted };
    },
    async scopedRecords(id: string, kind: string, args: Record<string, unknown>, reviewed: boolean) {
      const session = await this.credential(id);
      if (!session.restricted) throw Error("Restricted session required");
      const basic = kind === "jobs" || kind === "tasks";
      const result = await api(session.token,
        basic ? "/rest/v1/rpc/agent_records" : "/rest/v1/rpc/agent_operations", "POST", {
          company: config.company, ...(basic ? { kind } : { tool: kind }), args, reviewed,
        });
      if (!result) throw Error("Access unavailable");
      return result;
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

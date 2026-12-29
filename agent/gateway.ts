import { httpsOrigin } from "./installation.ts";
import { createServer, request } from "node:http";
import * as oidc from "openid-client";

const origin = httpsOrigin(process.env.BUILDTRACK_AGENT_ORIGIN);
const callback = origin + "/callback";
const issuer = new URL(httpsOrigin(process.env.BUILDTRACK_AUTH_ORIGIN));
const owner = process.env.BUILDTRACK_OWNER_EMAIL;
if (!owner) throw Error("Set BUILDTRACK_OWNER_EMAIL");
const config = await oidc.discovery(
  issuer,
  "buildtrack-agent-personal",
  { token_endpoint_auth_method: "none" },
  oidc.None(),
);
oidc.enableNonRepudiationChecks(config);
const sessions = new Map<string, number>();
const pending = new Map<
  string,
  { expires: number; verifier: string; state: string; nonce: string }
>();
setInterval(() => {
  const now = Date.now();
  for (const [key, time] of sessions) if (time <= now) sessions.delete(key);
  for (const [key, value] of pending)
    if (value.expires <= now) pending.delete(key);
}, 60000).unref();

createServer(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  function end(status: number, text = "") {
    res.writeHead(status).end(text);
  }
  function redirect(location: string) {
    res.setHeader("Location", location);
    end(303);
  }
  function read(key: string) {
    return (
      req.headers.cookie
        ?.split(/;\s*/)
        .find((c) => c.startsWith(key + "="))
        ?.slice(key.length + 1) ?? ""
    );
  }
  function cookie(key: string, value: string, age: number) {
    res.appendHeader(
      "Set-Cookie",
      key +
        "=" +
        value +
        "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" +
        age,
    );
  }
  const sid = "__Host-cdbAI",
    flow = "__Host-cdbFlow";
  const path = req.url ?? "";
  const get = req.method === "GET";
  if (
    req.headers.host !== new URL(origin).host ||
    req.headers["x-forwarded-proto"] !== "https" ||
    (!get && (req.method !== "POST" || req.headers.origin !== origin)) ||
    (req.headers.origin && req.headers.origin !== origin)
  )
    return end(403);
  try {
    if (get && path === "/login") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      );
      return end(
        200,
        `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>BuildTrack Workspace</title>
<style>
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f8f8f5;color:#232c28;font:16px system-ui}
main{width:min(86vw,360px);text-align:center}h1{font-size:28px;letter-spacing:-1px;font-weight:400}
svg{width:52px;fill:#356952}a{display:block;margin:32px 0 18px;background:#21372d;color:white;padding:16px;border-radius:12px;text-decoration:none;font-weight:600}
p{font-size:14px;line-height:1.5;color:#53625b}a:hover{background:#31523f}
</style><main><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M1 10 16 1l15 9v5L16 6 1 15zm0 8 7-4v8l8 5 8-5v-8l7 4v6l-15 8-15-8zM11 13l5-3 5 3v8l-5 3-5-3z"/></svg>
<h1><strong>BuildTrack</strong> Workspace</h1>
<a href="/signin">Sign in with your company account</a>
<p>Private workspace · Owner access only</p></main></html>`,
      );
    }
    if (get && path === "/signin") {
      if (pending.size >= 500) return end(429);
      const key = oidc.randomState(),
        verifier = oidc.randomPKCECodeVerifier(),
        state = oidc.randomState(),
        nonce = oidc.randomNonce();
      pending.set(key, {
        verifier,
        state,
        nonce,
        expires: Date.now() + 600000,
      });
      cookie(flow, key, 600);
      return redirect(
        oidc.buildAuthorizationUrl(config, {
          redirect_uri: callback,
          scope: "openid email",
          prompt: "login",
          state,
          nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
          code_challenge_method: "S256",
          response_type: "code",
        }).href,
      );
    }
    if (get && path.startsWith("/callback?")) {
      const key = read(flow),
        attempt = pending.get(key);
      pending.delete(key);
      cookie(flow, "", 0);
      if (!attempt || attempt.expires <= Date.now())
        return end(403, "Sign-in expired. Return to /login.");
      const tokens = await oidc.authorizationCodeGrant(
        config,
        new URL(origin + path),
        {
          pkceCodeVerifier: attempt.verifier,
          expectedState: attempt.state,
          expectedNonce: attempt.nonce,
          idTokenExpected: true,
        },
      );
      const user = await oidc.fetchUserInfo(
        config,
        tokens.access_token,
        tokens.claims()!.sub,
      );
      if (user.email !== owner || user.email_verified !== true)
        return end(403, "Account unavailable.");
      const id = oidc.randomState();
      sessions.delete(read(sid));
      sessions.set(id, Date.now() + 43200000);
      cookie(sid, id, 43200);
      return redirect("/");
    }
    const id = read(sid);
    if ((sessions.get(id) ?? 0) <= Date.now())
      return get && path === "/" ? redirect("/login") : end(401);
    if (!get && path === "/auth/logout") {
      sessions.delete(id);
      cookie(sid, "", 0);
      return end(204);
    }
    if (
      !/^\/(?:|app\.js|context\.js|style\.css|inter\.woff2|favicon\.ico|api(?:\/[a-z]+)?)$/.test(
        path,
      )
    )
      return end(404);
    const headers: Record<string, string> = { host: "127.0.0.1:4317" };
    for (const name of ["content-type", "x-workspace", "x-defer-directory"]) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    const upstream = request(
      {
        hostname: "127.0.0.1",
        port: 4317,
        socketPath: process.env.BUILDTRACK_SOCKET,
        path,
        method: req.method,
        headers,
      },
      (reply) => {
        res.setHeader("X-Employee", owner!);
        for (const name of [
          "content-type",
          "content-security-policy",
          "content-disposition",
        ]) {
          const value = reply.headers[name];
          if (value) res.setHeader(name, value);
        }
        res.writeHead(reply.statusCode ?? 502);
        reply.on("error", () => res.destroy()).pipe(res);
      },
    );
    upstream.on("error", () => (res.headersSent ? res.destroy() : end(502)));
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  } catch (error) {
    console.warn("Login failed", error instanceof Error ? error.name : "Error");
    end(403, "Sign-in failed. Return to /login.");
  }
}).listen(4320, "127.0.0.1");

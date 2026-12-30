# Deploy BuildTrack on a Linux VPS

Complete steps 1–4 of [Run BuildTrack for your team](self-hosting.md) first. This example hosts the web app and API on one Linux x64 server. Supabase still provides authentication, database and file storage. The optional [employee Agent service](../agent/README.md) runs separately.

Use a Debian or Ubuntu VPS with systemd, Git, Node.js 26.14 or newer, npm and [Caddy 2](https://caddyserver.com/docs/install). Install Node system-wide and check its path with `command -v node`. Point your app hostname at the VPS, including IPv6 only if configured. Allow inbound TCP 80 and 443 and retain your SSH access. Port 3100 stays on loopback.

## Build the app

Run these commands on the VPS as a regular user with sudo access. Replace `YOUR_ACCOUNT` with your GitHub account. Start with an empty directory and use the same login for future builds. The commands assume your default file permissions let Caddy and the API user read the build.

```sh
sudo useradd --system --create-home --shell /usr/sbin/nologin buildtrack
sudo install -d -m 755 -o "$USER" /srv/buildtrack
git clone https://github.com/YOUR_ACCOUNT/BuildTrack.git /srv/buildtrack
cd /srv/buildtrack
npm ci
test -e /etc/buildtrack.env || sudo install -m 640 -o root -g "$(id -gn)" /dev/null /etc/buildtrack.env
sudoedit /etc/buildtrack.env
```

Save the following in that file with your own values. Use the public HTTPS origin without a trailing slash. Add `VITE_TEAM_DOMAIN=yourcompany.com` only if you enabled Google sign-in. The browser receives every `VITE_` value. Keep database passwords and service keys out of this file.

```dotenv
APP_URL=https://app.yourcompany.com
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
```

Build with the same settings the API will use at runtime. Repeat the build whenever a browser setting changes.

```sh
node --env-file=/etc/buildtrack.env --run build
```

## Run the API

The build produces `dist/` and the API bundles. Keep the checkout and dependencies on the server. The [Node adapter](examples/vps-api.mjs) runs the PDF, share link and MCP handlers. Save this unit as `/etc/systemd/system/buildtrack.service`, adjusting the Node path if necessary.

```ini
[Unit]
Description=BuildTrack API
After=network.target

[Service]
User=buildtrack
WorkingDirectory=/srv/buildtrack
EnvironmentFile=/etc/buildtrack.env
ExecStart=/usr/bin/node docs/examples/vps-api.mjs
Restart=on-failure
PrivateTmp=true
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now buildtrack
curl -fsS http://127.0.0.1:3100/.well-known/oauth-protected-resource/mcp
```

The JSON should identify your public `/mcp` URL. If startup fails, check `sudo journalctl -u buildtrack -n 50` and confirm the service user can read the checkout and execute Node.

## Serve the app over HTTPS

Add this site to `/etc/caddy/Caddyfile`. Substitute the hostname from `APP_URL`. Caddy obtains the certificate and serves only the built frontend. The API routes must take precedence over the fallback for browser navigation.

```caddyfile
app.yourcompany.com {
    @api path /api/* /mcp /.well-known/oauth-protected-resource /.well-known/oauth-protected-resource/*
    handle @api {
        reverse_proxy 127.0.0.1:3100
    }
    handle {
        root * /srv/buildtrack/dist
        header /version.json Cache-Control "no-store"
        try_files {path} /index.html
        file_server
    }
}
```

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
curl -fsS https://app.yourcompany.com/version.json
curl -fsS https://app.yourcompany.com/.well-known/oauth-protected-resource/mcp
```

In Supabase **Authentication → URL Configuration**, set the Site URL to `https://app.yourcompany.com` and add `https://app.yourcompany.com/**` to the redirect URLs, using your actual hostname.

Continue with [step 6](self-hosting.md#6-first-sign-in). Sign in, refresh a nested job URL, test a share link and download a PDF. If Chromium fails to launch, check the service logs and [PDF setup](self-hosting.md#pdfs). You can set `CHROME_PATH` in the environment file and restart the service.

## Optional personal connections

The configuration above sends all API traffic to the Node adapter. For [Gmail and other personal connections](gmail.md#route-requests), give the connector service its own routes before the general API handler. Keep the connector port private.

## Update an installation

This example uses manual releases. A GitHub push alone leaves the server unchanged. Schedule downtime for this in-place update. Back up the database and files first, review migrations and record the old commit with `git rev-parse HEAD`.

```sh
cd /srv/buildtrack
sudo systemctl stop buildtrack
git pull --ff-only origin main &&
  npm ci &&
  node --env-file=/etc/buildtrack.env --run build
```

After a successful build, apply any required migrations from the linked checkout using step 2. Then start the API.

```sh
sudo systemctl start buildtrack
```

Repeat the HTTPS and sign-in checks. To roll back the code, check out the recorded commit, reinstall dependencies, rebuild and restart. Check schema compatibility first. Reverting Git leaves database changes in place.

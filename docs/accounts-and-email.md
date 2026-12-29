# Accounts and email

Connect your own Supabase project using the [self-hosting guide](self-hosting.md). Before enabling sign-in, install both database hooks, set the site URL to your web origin and limit redirect URLs to your own trusted destinations. The sample configuration uses localhost with SMTP disabled. Review it before applying any configuration to a hosted project.

Run `npm run company:list` against the linked project to verify the company and outstanding invitations. Use `npm run invite:owner -- owner@example.org "Example Builders"` with your own address and company name for initial setup. Owners and admins invite additional members from Settings → Members.

If a code fails to arrive, confirm the invitation address, expiration, sender verification, mail provider logs and rate limits. Never put sign-in codes or credentials in an issue. Google sign-in is optional. A displayed domain is not a membership grant.

# Privacy policy and terms: before publishing

`docs/privacy.md`, `docs/terms.md` and `docs/dropbox-review.md` are drafts. They are written from what the code does on `main`, but they are not legal advice, and none of them is in force. Nothing in the app links to them. Have a lawyer read them before they go live.

## Fill in

Each placeholder appears in square brackets in the drafts.

| Placeholder | In | What to put |
|---|---|---|
| `[OPERATOR NAME]` | privacy, terms | The legal name of whoever runs app.buildtrack.run |
| `[OPERATOR ADDRESS]` | privacy, terms | Its mailing address |
| `[CONTACT EMAIL]` | privacy, terms | An address that receives mail. Namecheap's email forwarding for @buildtrack.run is off (`docs/accounts-and-email.md`), so a new @buildtrack.run address needs a mailbox or forwarding first |
| `[EFFECTIVE DATE]` | privacy, terms | The date each takes effect |
| `[DATA REGION]` | privacy | Where the live Supabase project, and Vercel's functions, run |
| `[LOG PERIOD]` | privacy | How long Vercel, Supabase and Resend keep logs on the plans in use |
| `[BACKUP PERIOD]` | privacy | How long the Supabase plan in use keeps backups, so how long deleted data can survive |
| `[DELETION DAYS]` | privacy | How many days you promise to act on a request |
| `[NOTICE DAYS]` | privacy, terms | Notice before a significant change, or before ending service |
| `[FEES]` | terms | Fees and payment terms. None are charged today |
| `[LIABILITY CAP]` | terms | The most you are liable for, such as the fees paid in the last 12 months |
| `[GOVERNING STATE]`, `[VENUE]` | terms | The law and courts that apply |
| `[PRIVACY URL]`, `[TERMS URL]` | dropbox-review | Where the two pages are published |
| `[REVIEWER ACCESS]` | dropbox-review | How Dropbox's reviewer can try the app, such as an invite to a test company |
| `[needs #94]` | all three | The sentence describes uploading and making folders in Dropbox (pull request #94). Remove the marker once it has merged, or the sentence if it doesn't |

`dropbox-review.md` ships to everyone who runs BuildTrack, so it names no company or person: "the operator" is whoever runs the install and owns its Dropbox app.

## Decide

- **Who "we" is.** The operator named above publishes both pages.
- **Drop `files.metadata.write` and `sharing.read`** before applying, as `dropbox-review.md` recommends. Every company already connected keeps the old scopes until an owner or admin connects again, so ask them to. Or keep the two scopes and say why in the application.
- **Who may upload to Dropbox.** #94 lets any member upload and make folders. The terms say so.
- **When to apply.** Dropbox says it won't review an app until it has linked 50 accounts, though some apps may be eligible sooner.
- **Promises the code can't enforce.** The drafts commit to telling owners about a breach and about significant changes by email, and to acting on requests within a set time. These are done by hand: nothing in BuildTrack sends such email. Keep, reword or cut them.
- **Anything to add.** For example a statement that you don't sell personal information, or rights under a particular state's law. None is in the drafts.
- **Dropbox files in sent packages.** Privacy says "We do not keep copies of your Dropbox files", and `dropbox-review.md` says BuildTrack "keeps no copies of files". Both must change when a Dropbox file can go inside a sent package, which keeps a frozen copy (plan F15).
- **Where the pages go.** buildtrack.run's pages aren't in this repository. Once published, the app's sign-in screen could link to them. Nothing links to them yet.

## Acting on a deletion request

What the database does today, for whoever handles the request (`supabase/migrations/`):

- **A company's data.** An owner disconnects Dropbox first in Settings → Files, so Dropbox is told. Then deleting the company's row in `companies` deletes its records, their whole history, its members, its invites and its Dropbox connection. Files in the `files` bucket under `<company id>/` are not deleted with it: remove that folder in Supabase Storage.
- **One person.** Removing them from a company (Settings → Members) ends their access. Their sign-in account stays until it is deleted in Supabase, under Authentication → Users. Their name stays on history entries and in the company's team list, which is company data.
- **One record.** Deleting it in the app keeps its earlier versions in `record_history`. Removing those takes a database delete by the operator.

## Self-hosted installs

A self-hosted install publishes its own privacy policy and terms, if it needs them. These drafts describe the hosted service at app.buildtrack.run, and are a starting point at most. See `docs/self-hosting.md`.

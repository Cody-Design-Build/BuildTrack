# BuildTrack privacy policy

> **DRAFT. Not in force.** This is a draft for review. It is not BuildTrack's privacy policy yet, and nothing in it applies until it is published with an effective date. Every part in [SQUARE BRACKETS] must be filled in or removed first: see [legal.md](legal.md).

Effective date: [EFFECTIVE DATE]

This policy explains what BuildTrack stores when your company uses it at app.buildtrack.run, who can see it, and how to have it removed. BuildTrack at app.buildtrack.run is run by [OPERATOR NAME] ("we").

## Who this covers

- **Your company's members.** People invited to a company on app.buildtrack.run, who sign in.
- **People your company keeps details about.** Customers, vendors and others whose names and contact details a company enters. The company decides what to enter and why. If that's you, ask that company first. You can also write to us (see Contact).

It does not cover:

- **Copies of BuildTrack that others run.** BuildTrack is open source. A company that runs its own copy (a "self-hosted" install) keeps its data in its own accounts, and we never receive it. That company is responsible for its install and its own privacy policy.
- **The demo** at demo.buildtrack.run. It runs on sample data kept only in your own browser.

## What we store

- **Your account.** Your email address, your name (from Google, or the first part of your email), your company and your role (owner, admin or member). Before you join, the invite for your email address, which works once and expires after 7 days. We keep the invite after that, with who sent it and who used it.
- **Sign-in.** You sign in with a 6-digit code we email you. Where the operator has turned on Google sign-in for one email domain, people with an account in that domain can use Google instead. There are no passwords. If you sign in with Google, our sign-in provider keeps the profile Google sends (such as your name, email address and picture), not only your name.
- **Sessions and logs.** Our sign-in provider records each sign-in session and keeps an audit log of sign-ins, both with the IP address and device (browser) details. Our host's request logs can hold IP addresses too.
- **Agents and the command line.** When you approve an AI agent or a command-line login, our sign-in provider's OAuth server stores that approval. Every saved change records which agent or login made it and in which sign-in session. The command line keeps its sign-in on your own computer, readable only by your user.
- **Your company's records.** Jobs, budgets, proposals, invoices, bills, bids, tasks, notes, and the people and companies you work with, with their contact details.
- **The history of every change.** Each change to a record is kept: what it was before and after, who made it, when, and which AI agent or command-line login made it for them, if one did. A record deleted in BuildTrack keeps its earlier versions in this history.
- **Files you upload.** Signed proposals, attachments on bills, bid packages and bids, and PDFs that BuildTrack makes of your documents. They are kept in your company's private file store. If your company has connected Dropbox and a job has its own Dropbox folder, attachments on that job's bills, bid packages and bids go to that folder in Dropbox instead, and BuildTrack keeps only their name, type, size, date and Dropbox id. A file Dropbox does not take is kept in BuildTrack's file store instead. Signed proposals always stay in BuildTrack's file store.
- **Plugins your company installs.** An installed plugin's code is stored as one of your company's records.
- **Your Dropbox connection, if your company makes one.** See Dropbox below.
- **Server logs.** BuildTrack's server logs can hold some of your company's data: the name of each document it makes a PDF of, error messages from the agent server, and the error text Dropbox sends, with tokens removed.

We do not run analytics or advertising scripts in the app.

## Your browser

The app keeps a copy of your company's data and files in your browser, so it works quickly. Signing out from the user menu removes that copy. Choices for your own screen, such as the theme, are kept in your browser and are not sent to us.

## Who can see it

- **Members of your company.** The database gives each signed-in person access only to their own company's data. Owners and admins also invite and remove people, change roles, connect Dropbox and install plugins.
- **Anyone holding a PDF link.** When an agent or the command line asks for a PDF of a document, it gets a signed link to the file. Anyone holding that link can open that one file for 10 minutes.
- **Plugins your company installs.** Owners and admins choose how a plugin runs. A sandboxed plugin sees only the records it lists and cannot reach the internet. A plugin installed to run inside the app has the signed-in person's access, and can send your company's data wherever its code sends it. Install that kind only from someone you trust.
- **Agents you connect.** If you connect an AI agent (such as Claude) to BuildTrack, it acts as you, with exactly your access. What it reads goes to that agent's provider under your agreement with them. You can disconnect it, or a command-line login, in Settings → Agents.
- **The services BuildTrack runs on.** Supabase (database, sign-in and file storage), Vercel (hosting the app and its server), Resend (sending sign-in codes), Google (only if you sign in with Google) and Dropbox (only if your company connects it). Your data is stored in [DATA REGION].
- **People who run BuildTrack**, when they need to: to keep it working, to fix a problem you report, or to act on a request from you.

## Dropbox

An owner or admin can connect the company's Dropbox in Settings → Files and choose which folders BuildTrack shows. The connection acts as the Dropbox account that allowed it.

What BuildTrack does in Dropbox:

- While an owner or admin chooses folders, it lists the folder names in the Dropbox account for them.
- It lists the chosen folders and reads file names, sizes and dates, so members can browse and search them.
- It asks Dropbox for a short-lived link when someone opens a file, and for small preview images (thumbnails).
- When someone uploads a file or makes a folder from BuildTrack, or attaches a file to a bill, bid package or bid on a job that has its own Dropbox folder, it puts it in a folder that is inside the chosen folders when the upload starts. It never overwrites a file already there: a file with the same name is saved under Dropbox's numbered name.
- When browsing, searching, previewing or opening, it shows members only what is inside the chosen folders.
- An AI agent or command-line login you connect works with Dropbox as you, through the same server: it lists, searches and reads the details of files inside the chosen folders, tags and links them, runs the folder check, and makes a job's folders after you say yes. It gets no file contents and no links to them, and it cannot connect, disconnect or choose folders. What it reads (file and folder names, paths, sizes and dates) goes to that agent's provider, as anything else it reads does.
- It does not delete anything in your Dropbox. Its server has no call that could, and a check stops any version that adds one from being built.

What we store about it:

- **A token** that lets BuildTrack reach the Dropbox account. It is encrypted, with a key that only BuildTrack's server holds.
- **The Dropbox account's id and name**, the team's id if it has one, and the chosen folders (their Dropbox id, name and path). The account's email address is read from Dropbox when Settings shows it, and is not stored.
- **Files someone tagged or linked to a record.** For those, BuildTrack keeps the file's name, path, size and date as last seen, whether it has gone missing from the chosen folders, and your company's tags and links.

Every member can see, in Settings → Files: the connected Dropbox account's name and email address, the team's name if it has one, the email address of whoever connected it, and the chosen folders' full paths, which include the names of the folders above them.

We do not keep copies of your Dropbox files. Opening a file goes straight from Dropbox to your browser by a short-lived link. Thumbnails pass through BuildTrack's server on their way to you, and are not saved there. Uploads go from your browser straight to Dropbox, or, for files over 150 MiB, in 4 MiB pieces through BuildTrack's server, which does not keep them.

**To disconnect,** an owner or admin opens Settings → Files and chooses **Disconnect**. BuildTrack asks Dropbox to cancel its access, then deletes the whole connection: the token, the account's id and name, the team, the chosen folders and who connected it. If Dropbox can't be reached, or refuses, the connection is deleted anyway, and Settings tells the admin to remove BuildTrack under connected apps in the Dropbox account's settings. Your files in Dropbox are not touched. Tags, links and the last-seen file details stay with your company's records until you delete them or ask us to. You can also remove BuildTrack under connected apps in your Dropbox account's settings, which cancels its access from Dropbox's side.

## How long we keep it

We keep your company's data while your company uses BuildTrack, including the history of every change. Removing an attachment does not delete the uploaded file from your company's file store. Our service providers keep logs and backups for [LOG PERIOD] and [BACKUP PERIOD].

Settings → Data → **Download backup** saves a copy of your company's records as a file at any time.

## Removing your data

Write to [CONTACT EMAIL] to ask for a copy of what we hold about you, to correct it, or to delete it. We will act within [DELETION DAYS] days. We can delete:

- your sign-in account;
- all of a company's records, their history, its uploaded files and its Dropbox connection, at an owner's request.

Removing someone from a company ends their access to it. It does not delete their sign-in account: ask us for that.

If you are a customer or vendor of a company that uses BuildTrack, that company decides what it keeps about you. Ask it first. We will pass your request on to it.

## Keeping it safe

- The database enforces who can see what, not just the app.
- Sign-in uses emailed codes or Google. Passwords are refused.
- The Dropbox token is encrypted, and the key is held only in the server's settings.
- The app and its server are reached over HTTPS.

No system is perfectly secure. If we learn that your data was exposed, we will tell your company's owners.

## Changes

We will post any change to this policy here with a new effective date, and tell company owners by email [NOTICE DAYS] days before a significant change applies.

## Contact

[OPERATOR NAME], [OPERATOR ADDRESS], [CONTACT EMAIL]

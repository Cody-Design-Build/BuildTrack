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
- **Sign-in.** You sign in with a 6-digit code we email you, or with a Google account where your company has set that up. There are no passwords. Our sign-in provider keeps a log of each sign-in request.
- **Your company's records.** Jobs, budgets, proposals, invoices, bills, bids, tasks, notes, and the people and companies you work with, with their contact details.
- **The history of every change.** Each change to a record is kept: what it was before and after, who made it, when, and which AI agent or command-line login made it for them, if one did. A record deleted in BuildTrack keeps its earlier versions in this history.
- **Files you upload.** Signed proposals, attachments on bills and bids, and PDFs that BuildTrack makes of your documents. They are kept in your company's private file store.
- **Your Dropbox connection, if your company makes one.** See Dropbox below.

We do not run analytics or advertising scripts in the app.

## Your browser

The app keeps a copy of your company's data and files in your browser, so it works quickly. Signing out from the user menu removes that copy. Choices for your own screen, such as the theme, are kept in your browser and are not sent to us.

## Who can see it

- **Members of your company.** The database lets each person read and change only their own company's data. Owners and admins also invite and remove people, change roles, connect Dropbox and install plugins.
- **Agents you connect.** If you connect an AI agent (such as Claude) to BuildTrack, it acts as you, with exactly your access. What it reads goes to that agent's provider under your agreement with them. You can disconnect it in Settings → Agents.
- **The services BuildTrack runs on.** Supabase (database, sign-in and file storage), Vercel (hosting the app and its server), Resend (sending sign-in codes), Google (only if you sign in with Google) and Dropbox (only if your company connects it). Your data is stored in [DATA REGION].
- **People who run BuildTrack**, when they need to: to keep it working, to fix a problem you report, or to act on a request from you.

## Dropbox

An owner or admin can connect the company's Dropbox in Settings → Files and choose which folders BuildTrack shows. The connection acts as the Dropbox account that allowed it.

What BuildTrack does in Dropbox:

- While an owner or admin chooses folders, it lists the folder names in the Dropbox account for them.
- It lists the chosen folders and reads file names, sizes and dates, so members can browse and search them.
- It asks Dropbox for a short-lived link when someone opens a file, and for small preview images (thumbnails).
- When someone uploads a file or makes a folder from BuildTrack, it puts it in a chosen folder. [needs #94]
- It shows members only what is inside the chosen folders.
- It does not delete anything in your Dropbox. Its server has no call that could, and a check stops any version that adds one from being built.

What we store about it:

- **A token** that lets BuildTrack reach the Dropbox account. It is encrypted, with a key that only BuildTrack's server holds.
- **The Dropbox account's id and name**, the team's id if it has one, and the chosen folders (their Dropbox id, name and path). The account's email address is read from Dropbox when Settings shows it, and is not stored.
- **Files someone tagged or linked to a record.** For those, BuildTrack keeps the file's name, path, size and date as last seen, and your company's tags and links.

We do not keep copies of your Dropbox files. Opening a file goes straight from Dropbox to your browser by a short-lived link. Thumbnails pass through BuildTrack's server on their way to you, and are not saved there. Uploads go from your browser straight to Dropbox, or for large files in pieces through BuildTrack's server, which does not keep them. [needs #94]

**To disconnect,** an owner or admin opens Settings → Files and chooses **Disconnect**. BuildTrack tells Dropbox to cancel its access, then deletes the stored token. Your files in Dropbox are not touched. Tags, links and the last-seen file details stay with your company's records until you delete them or ask us to. You can also remove BuildTrack under connected apps in your Dropbox account's settings, which cancels its access from Dropbox's side.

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

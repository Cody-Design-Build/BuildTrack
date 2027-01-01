# Developing BuildTrack

How to run, build and change BuildTrack. What each feature does is in [guide.md](guide.md).

## Run it locally


```
npm install
npm run dev
```

That runs BuildTrack in your browser on sample data, with no sign-in. `npm run dev:live` connects your machine to the live database instead (it reads `.env.live.local`; edits there are real). How sign-in, invites and email work on the live app is in [accounts-and-email.md](accounts-and-email.md).

## UI style guide

The UI is built with [shadcn/ui](https://ui.shadcn.com) components (in `src/components/ui/`) on Tailwind CSS v4. Colours come from the theme engine (see Appearance below) as CSS tokens; the older hand-written styles in `src/styles.css` are loaded in a lower cascade layer, so Tailwind classes always win where they meet. Add more components with `npx shadcn@latest add <name>`.

Before changing a screen, inspect the [shared UI kit](../src/components/ui/), the component you plan to use and a similar control elsewhere in the app. Use the existing component and its variants first. If a pattern needs to change across the app, update the shared component and review its callers.

- **Buttons.** Use [Button](../src/components/ui/button.tsx) and keep its corner radius, theme colours, hover and focus states. Use the default variant for primary actions, `outline` for visible secondary actions and `ghost` for quiet toolbar controls. Keep action buttons rectangular and icon buttons square with the kit’s rounded corners. Reserve fully rounded shapes for elements such as avatars and status dots.
- **Close controls.** Use the built-in dismiss control for dialogs and sheets. For a custom panel header, align the X with the panel’s right edge. Use a Lucide icon and an accessible name. Keep one dismiss button per panel. Use `asChild` when composing a sheet close action with a Button.
- **Layout.** Follow the surrounding page’s header, spacing and typography. Use semantic theme tokens such as `bg-card` and `text-muted-foreground`. Keep layout adjustments local and avoid overriding the component’s visual styling.
- **Verification.** Check the changed control with sample data at desktop and phone widths. Verify keyboard focus, accessible names and the resulting action. Check light and dark themes when changing colours.

For example, the Settings header uses this visible secondary action.

```tsx
<Button variant="outline" size="icon-lg" aria-label="Close Settings" onClick={closeSettings}>
  <X className="size-5" />
</Button>
```

## Appearance: themes, colour schemes, typography, surfaces and spacing

### Sidebar controls

Keep the resize target 8 px wide and transparent. On hover or drag, show a centered 2 × 32 px grip in the theme’s muted foreground. Use half opacity on hover and full opacity while dragging. Keep the full-height divider unchanged and reserve the primary accent for actions. Show a clear keyboard focus indicator and preserve arrow-key resizing, Home and double-click reset. Use the shared [sidebar resize control](../src/components/SidebarResize.tsx) on both sides.

Keep the Agent composer focused on the message. Its gear opens instructions, linked records and attachments in that order. Show a file count in the composer so people can see what will go with the next message even after closing settings.

### Theme controls

**Settings → Appearance** treats a **theme** (`Look`) as the complete bundle of every visual choice, while letting each layer be adjusted independently:

- **Starter themes** (`src/theming/starters.ts`): curated complete bundles (BuildTrack, Cozy Walnut, Sage Studio, Concrete Craft, Blueprint Technical, Graphite Minimal, Site Hi-Vis, Tokyo Terminal, Flexoki Paper) that set colour scheme, mode, typeface, corners, surface style, spacing density and text size together in one click.
- **Your saved themes (Presets)** & **Company theme**: save any complete look under a name to switch back any time; owners and admins can set a company default theme (`companyLook`).
- **Mode & Colour scheme** (`src/theming/packs/`): colour palettes only (BuildTrack & Field, Warm & Natural, Omarchy & Editor, plus browser-imported Omarchy `colors.toml` or `.buildtrack-theme.json`). Switching colour schemes changes colours only without altering your font, corners, surfaces or spacing. Includes **Accent colour** and collapsible **Customize individual colours** per mode.
- **Typography**: 7 layout-safe UI fonts (Inter, Plus Jakarta Sans, DM Sans, IBM Plex Sans, Nunito, JetBrains Mono, System), **Text size** (`compact`, `default`, `comfortable`), and **Numbers in a monospaced font**.
- **Corners, Surfaces & Spacing**: single `radius` in px (`0–20px`, with proportional CSS scaling in `src/index.css` and `src/styles.css` so `0px` is truly square everywhere), **Surface style** (`flat`, `standard`, `elevated`), and **Spacing density** (`compact`, `default`, `spacious`).

Remembered in the browser (`bt-appearance`, `bt-presets`; `index.html` applies the look before the first paint from a cache `src/appearance.ts` keeps in `bt-theme-boot`) and, on shared data, in the person's `preferences` record, so it follows them between devices (`src/components/AppearanceSync.tsx`). Customer documents (budgets, invoices, PDFs) never follow the app's look: they draw with the company's document templates (Standard, black on white, unless the company has activated its own; see Document templates below).

How it works:

- A colour scheme is data (`ThemeDefinition` in `src/theming/types.ts`): a name and light and/or dark colours. Only `background`, `foreground` and `primary` are required; `src/theming/engine.ts` works out the rest (cards, borders, text shades, hover, status and the ten category colours behind labels and Accent) and writes the `[data-theme]` CSS. A scheme with one mode keeps it whatever mode is chosen.
- Shipped colour schemes live in `src/theming/packs/` and curated starter themes live in `src/theming/starters.ts`. Older saved looks with `font: 'theme'` or `corners: 'sharp' | 'standard' | 'round'` are migrated automatically into explicit `font` and `radius` values in `cleanLook()` (`src/appearance.ts`). The default scheme's CSS is also written into `index.html` at build time (`vite.config.ts`), so the first visit's first paint is already in BuildTrack's colours; no theme's colours are written by hand in CSS.
- A person's look (`Look`) is a colour scheme plus any custom colour overrides and independent style tokens (`font`, `radius`, `surface`, `density`, `textSize`, `numbers`); `src/appearance.ts` applies them as `data-*` attributes and `--radius`/`--app-font` on `<html>`, and `src/themes.css` derives surfaces, shadows, spacing and typography tokens from them.

## Document templates

Documents are drawn from templates (Mustache HTML and a stylesheet), not React: the built-in bundle **Standard** (`src/documents/standard/`), or a version of the company's own. `renderDocument()` (`src/documents/render.ts`) makes the one page that shows on screen (in a sandboxed frame, `src/components/DocumentFrame.tsx`), prints, and becomes the server's PDF (`src/documents/server/`).

- **The kit** (`src/documents/kit/`): Settings → Document templates → Download kit saves the templates as files with a guide written from the view's schema, every sample, and a `preview.html` that draws them from disk.
- **A company's own design** (`src/core/documents/bundle.ts`): an uploaded kit is checked (`bundle-check.ts`: no scripts, handlers, frames, forms, `<meta>`, `<base>` or `<link>`; every address a file in the bundle; every field resolved against `VIEW_SCHEMA` at the section it's in; 2 MB a file, 10 MB a bundle) and kept as a version in `documentBundles`, each file once in `bundleFiles` by its SHA-256 (text, or a stored file in the `files` bucket for an image or font; Standard's Inter is recognised by hash and never stored). A version's id is the SHA-256 of its files map, so it names exactly the files it draws: `compile()` refuses a version whose id doesn't match its files, a text file whose hash isn't its id or a stored file named otherwise, and whoever reads a stored file's bytes (`storedDataUrl` in `src/documents/inline.ts`) checks their hash too, so nobody can change what an active version draws by editing records or the bucket, which every member may write. The same files uploaded again are the same version. The active version is the value `documentBundle`, which only owners and admins can change (`adminOnly` in `src/records.ts`, enforced by the database). `activeBundle(db)` is what screen, print and `/api/pdf` draw with; a version that can't be drawn falls back to Standard and document pages say why. Its images and fonts are written into the page as `data:`, which is all the page's policy lets it load.
- **Pages** (`src/documents/pages.ts`): written pages (`pages/<name>.md`) and data pages (`data-pages/<source>.mustache`), each drawn in the frame `pages/page.mustache` with `theme/pages.css` after the bundle's stylesheet. They show the merge fields (`MERGE_FIELDS`, `src/core/documents/merge.ts`) and the data sources (sources/v1, `src/core/documents/data.ts`) of the plugins that are on. Markdown first, then merge: micromark draws the Markdown with raw HTML escaped, then Mustache fills the fields, escaping every value, so a value can't add markup. `{{block <source>}}` alone on a line becomes `{{#<source>}}{{> <source>}}{{/<source>}}` with its paragraph removed (`blocks/<source>.mustache`), and a section or comment tag alone in a paragraph loses the paragraph. Links and images are left out when drawn. Standard's pages are `src/documents/standard/pages.ts`, loaded only where pages are drawn (the preview, the kit, the upload check), so documents don't carry them; a company's version holds only the page files it has (`Bundle.pages`) and `pageFiles()` uses Standard's for the rest, so a version made before pages draws them all. `checkBundle` (`src/core/documents/check.ts`, with micromark) adds to `bundle-check.ts` what only an upload can check: every name in a page, data page, block or the frame resolved against the merge fields and the sources (a source no plugin has stops, one whose plugin is off is noted), and links and images in a page.
- **Package layouts** (`src/core/documents/package.ts`): `layouts/<name>.json` in a bundle (Standard's in `src/documents/standard/layouts/`; a version with none of its own uses Standard's) lists the kinds it is for, its parts (`{"document": "this"}`, `{"page": …}`, `{"data": …}`) and whether pages are numbered. A layout is part of the version (hashed into its id) and checked at upload (`layout-check.ts` for its shape, `check.ts` for the pages, data pages and sources it names, `bundle-check.ts` for its kinds). Download PDF offers one entry per layout for the document's kind; `/api/pdf` draws each part on its own (`src/documents/assemble.ts`), merges them with the job's files and stamps "Page N of M" (`src/documents/server/assemble.ts`, `@cantoo/pdf-lib`, traced into `api/pdf.js` only). With no server the app prints the parts in one sealed frame.
- **Tests:** `npm run test:documents` (Standard against the frozen React renderer at 0 pixels, the kit, `scripts/documents-bundle.test.ts` for uploads and their checks, and `scripts/documents-pages.test.ts` for pages); `scripts/pdf.test.ts` proves a PDF draws with the active version, and packages: 21 pages from a 10-page PDF and two images numbered through, an owner-password PDF merged whole, a layout naming a missing page refused, and the proposal inside "Proposal + contract" equal to "Proposal only" at 0 pixels apart from the stamp.

## Build

```
npm run build
```

The finished site is written to `dist/`. Serve that folder with any static web server, for example:

```
npx serve dist
```

(Opening `index.html` straight from the disk won't work, because each page lives at its own address such as `/jobs`.)

A build without Supabase settings runs on sample data stored in the browser (localStorage); use **Settings → Data → Reset sample data** to start over. The live site is built by Vercel with the Supabase settings, so it signs in and uses the shared data.

## Where things live

- **The app itself:** this folder. `src/` holds the code: the kernel (store, shell, shared components) at the top level and every feature in `src/plugins/` (see [its README](../src/plugins/README.md)), and the MCP server for AI agents in `src/agent/` (see [AI agents and skills](agents.md)). `npm run build` writes the finished site to `dist/` and the agent server to `api/_agent.mjs`.
- **Live data:** in Supabase, one row per record in the `records` table, filed under a company (`supabase/migrations/`). Files are in the private `files` storage bucket under the company's id. Signing out clears the browser's copy.
- **Browser-only data:** your browser saves a local copy under `buildtrack-db-v6`, read with `readyDb()` (`src/seed.ts`), as data from the database is: missing lists are filled in (with a plugin's sample records when the company has never had that list). A copy saved in the days before BuildTrack went live (one budget table per job) is replaced with fresh sample data. To export or restore a copy, go to **Settings → Data**.

Legacy message records are removed when the app loads saved data or restores an older backup. Other records are retained.

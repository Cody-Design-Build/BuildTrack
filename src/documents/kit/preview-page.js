// The script of a kit's preview.html (written by preview.ts), plain JavaScript run from disk under
// a policy with no eval. It draws a sample with the kit's templates as BuildTrack does
// (renderDocument in src/documents/render.ts: the same page, the same Mustache), either the kit
// as downloaded, held in the page, or a folder the person picks, re-read whenever a file changes.
(() => {
  'use strict';
  const KIT = JSON.parse(document.getElementById('kit').textContent);
  const P = KIT.paths;
  const $ = (id) => document.getElementById(id);
  const THEME = P.css.slice(0, P.css.lastIndexOf('/') + 1);
  const WIDTHS = [1280, 768, 390];

  // ---- What is shown: the kit as downloaded, or a folder ----

  const downloaded = { folder: null, live: false, text: KIT.text, assets: KIT.assets, samples: KIT.samples, problems: [] };
  let kit = downloaded;

  const remembered = (() => {
    try { return JSON.parse(localStorage.getItem('buildtrack-kit-preview') || '{}'); } catch { return {}; }
  })();
  const state = {
    view: remembered.view === 'print' ? 'print' : 'screen',
    width: WIDTHS.includes(remembered.width) ? remembered.width : 1280,
    data: remembered.data === true,
  };
  const remember = () => {
    try { localStorage.setItem('buildtrack-kit-preview', JSON.stringify(state)); } catch { /* private window: not remembered */ }
  };

  // ---- Drawing, as renderDocument does ----

  const templateName = (path) => (path.startsWith(P.templates) && path.endsWith('.mustache') ? path.slice(P.templates.length, -'.mustache'.length) : null);

  /**
   * Every template by name, each image it names (relative to it, e.g. ../theme/assets/logo.png) put
   * in as a data: address, as BuildTrack does. A file's last newline would print between table
   * cells, so it is dropped.
   */
  function templates(k) {
    const out = {};
    for (const [path, text] of Object.entries(k.text)) {
      const name = templateName(path);
      if (name && !name.includes('/')) out[name] = withAssets(k, text, P.templates).replace(/\n$/, '');
    }
    return out;
  }

  const ADDRESS = /(\b(?:src|href|xlink:href|poster)\s*=\s*)(["'])([^"'{}]+)\2/g;
  /** A template's text with each file it names from the kit put in as a data: address. */
  function withAssets(k, text, base) {
    const file = (ref) => (/^(data:|#)/.test(ref) ? null : k.assets[resolve(base, ref.trim())]);
    return text
      .replace(ADDRESS, (whole, attr, q, ref) => (file(ref) ? `${attr}${q}${file(ref)}${q}` : whole))
      .replace(URL_IN_CSS, (whole, _q, ref) => (file(ref) ? `url(${file(ref)})` : whole));
  }

  function resolve(base, ref) {
    const parts = (base + ref).split('/');
    const out = [];
    for (const p of parts) {
      if (p === '..') out.pop();
      else if (p !== '.') out.push(p);
    }
    return out.join('/');
  }

  const URL_IN_CSS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
  /** The stylesheet with each file it names (relative to it) put in as a data: address. */
  function stylesheet(k) {
    return (k.text[P.css] || '').replace(URL_IN_CSS, (whole, _q, ref) => {
      const file = /^(data:|#)/.test(ref) ? null : k.assets[resolve(THEME, ref)];
      return file ? `url(${file})` : whole;
    });
  }

  /** The whole page for a sample, exactly as renderDocument makes it. */
  function page(view, tpl, css) {
    const layout = tpl[view.kind] != null ? tpl[view.kind] : tpl[P.layout];
    const doc = Mustache.render(layout, view, tpl);
    return `<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${KIT.policy}"><meta charset="utf-8"><title>${Mustache.escape(view.name)}</title><style>${css}</style></head><body><div class="bd-page">${doc}</div></body></html>`;
  }

  /** What is wrong with the kit, file by file, before anything is drawn. */
  function problems(k) {
    const out = [...k.problems];
    const tpl = templates(k);
    if (tpl[P.layout] == null) out.push(`${P.templates}${P.layout}.mustache is missing: every kind without its own layout uses it.`);
    if (k.text[P.css] == null) out.push(`${P.css} is missing.`);
    for (const [path, text] of Object.entries(k.text)) {
      if (!templateName(path)) continue;
      try {
        Mustache.parse(text);
      } catch (e) {
        out.push(`${path}: ${e.message}`);
      }
      if (/\{\{\s*[{&]/.test(text)) out.push(`${path} prints unescaped HTML ({{{…}}} or {{&…}}), which BuildTrack won't accept.`);
    }
    for (const [, , ref] of (k.text[P.css] || '').matchAll(URL_IN_CSS)) {
      if (/^(data:|#)/.test(ref)) continue;
      if (/^[a-z]+:|^\/\//i.test(ref)) out.push(`${P.css} loads ${ref}: documents can't load anything from outside. Put the file in ${P.assets}.`);
      else if (!k.assets[resolve(THEME, ref)]) out.push(`${P.css} uses ${ref}, which isn't in ${THEME}.`);
    }
    return out;
  }

  // ---- The page size, from the stylesheet's @page rule ----

  const UNITS = { in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, px: 1 };
  const SIZES = { letter: [8.5, 11], legal: [8.5, 14], a4: [8.27, 11.69], a5: [5.83, 8.27] };
  const length = (s) => {
    const m = /^(-?[\d.]+)(in|cm|mm|pt|pc|px)$/.exec(s.trim());
    return m ? Number(m[1]) * UNITS[m[2]] : null;
  };
  function pageBox(css) {
    const box = { width: 816, height: 1056, margin: 48, named: 'Letter, 0.5in margins' };
    const rule = /@page\s*\{([^}]*)\}/i.exec(css);
    if (!rule) return box;
    const size = /(?:^|;)\s*size\s*:\s*([^;]+)/i.exec(rule[1]);
    const margin = /(?:^|;)\s*margin\s*:\s*([^;\s]+)\s*(?:;|$)/i.exec(rule[1]);
    if (size) {
      const words = size[1].trim().toLowerCase().split(/\s+/);
      const named = SIZES[words[0]];
      const lengths = words.map(length).filter((n) => n != null);
      if (named) [box.width, box.height] = named.map((n) => n * 96);
      else if (lengths.length === 2) [box.width, box.height] = lengths;
      if (words.includes('landscape')) [box.width, box.height] = [box.height, box.width];
    }
    if (margin && length(margin[1]) != null) box.margin = length(margin[1]);
    box.named = `${size ? size[1].trim() : 'letter'}, ${margin ? margin[1] : '0.5in'} margins`;
    return box;
  }

  /** The page with its print rules applied on screen, on a sheet with the page's margins. */
  function printPage(html, css, box) {
    const forced = css.replace(/@media\s+print\b/gi, '@media all');
    return html.replace(`<style>${css}</style>`, () => `<style>${forced}</style><style>@media screen { html { background: #fff; } body { padding: ${box.margin}px; } }</style>`);
  }

  // ---- The list of documents ----

  const kindsShown = () => {
    const known = KIT.kinds.map((k) => k.id);
    const extra = [...new Set(kit.samples.map((s) => s.kind))].filter((k) => !known.includes(k));
    return [...KIT.kinds, ...extra.map((id) => ({ id, label: id, plural: id }))];
  };
  const current = () => kit.samples.find((s) => s.id === decodeURIComponent(location.hash.slice(1))) || kit.samples[0];

  function drawList() {
    const list = $('list');
    list.textContent = '';
    for (const kind of kindsShown()) {
      const samples = kit.samples.filter((s) => s.kind === kind.id);
      if (!samples.length) continue;
      const section = document.createElement('section');
      const h = document.createElement('h2');
      h.textContent = kind.plural;
      const n = document.createElement('span');
      n.textContent = String(samples.length);
      h.append(' ', n);
      const ul = document.createElement('ul');
      for (const s of samples) {
        const a = document.createElement('a');
        a.href = `#${encodeURIComponent(s.id)}`;
        a.dataset.id = s.id;
        const name = document.createElement('span');
        name.textContent = s.view.name;
        const sub = document.createElement('small');
        sub.textContent = s.about ? `Made up: ${s.about}` : s.view.title || s.id;
        a.append(name, sub);
        const li = document.createElement('li');
        li.append(a);
        ul.append(li);
      }
      section.append(h, ul);
      list.append(section);
    }
  }

  // ---- Showing one document ----

  function draw() {
    const sample = current();
    const frame = $('doc');
    const found = problems(kit);
    $('problems').hidden = !found.length;
    $('problems').textContent = '';
    for (const p of found) {
      const line = document.createElement('div');
      line.textContent = p;
      $('problems').append(line);
    }
    for (const a of $('list').querySelectorAll('a')) {
      const on = a.dataset.id === (sample && sample.id);
      if (on) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
      if (on) a.scrollIntoView({ block: 'nearest' });
    }
    for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === state.view));
    for (const b of document.querySelectorAll('[data-width]')) b.setAttribute('aria-pressed', String(Number(b.dataset.width) === state.width));
    $('widths').hidden = state.view !== 'screen';
    $('data').setAttribute('aria-pressed', String(state.data));
    $('json').hidden = !state.data;
    $('stage').classList.toggle('with-data', state.data);
    if (!sample) {
      $('doc-name').textContent = 'No samples';
      frame.removeAttribute('srcdoc');
      return;
    }
    $('doc-name').textContent = sample.view.name;
    $('doc-about').textContent = `${sample.file}${sample.about ? ` · ${sample.about}` : ''}`;
    $('json').textContent = JSON.stringify(sample.view, null, 2);
    const css = stylesheet(kit);
    const box = pageBox(css);
    let html;
    try {
      html = page(sample.view, templates(kit), css);
    } catch (e) {
      if (!found.length) {
        $('problems').hidden = false;
        $('problems').textContent = `Couldn't draw ${sample.file}: ${e.message}`;
      }
      frame.removeAttribute('srcdoc');
      return;
    }
    const width = state.view === 'print' ? box.width : state.width;
    $('paper').classList.toggle('sheet', state.view === 'print');
    $('paper').dataset.width = String(width);
    $('frame').style.width = `${width}px`;
    $('paper').title = state.view === 'print' ? box.named : '';
    frame.dataset.view = state.view;
    frame.dataset.sample = sample.id;
    frame.srcdoc = state.view === 'print' ? printPage(html, css, box) : html;
    frame.dataset.box = JSON.stringify(box);
  }

  /** Sizes the frame to its document and scales it to the stage; on a sheet, marks where pages begin. */
  async function fit() {
    const frame = $('doc');
    const width = Number($('paper').dataset.width) || 1280;
    $('frame').style.width = `${width}px`;
    let height = 1200;
    const doc = frame.contentDocument;
    if (doc && doc.documentElement) {
      try { await doc.fonts.ready; } catch { /* fonts that fail to load still lay out */ }
      height = Math.ceil(doc.documentElement.getBoundingClientRect().height);
    }
    const room = $('stage').clientWidth - (state.data ? $('json').offsetWidth : 0) - 48;
    const scale = Math.min(1, Math.max(0.2, room / width));
    Object.assign($('frame').style, { height: `${height}px`, transform: `scale(${scale})` });
    Object.assign($('paper').style, { width: `${width * scale}px`, height: `${height * scale}px` });
    const breaks = $('breaks');
    breaks.textContent = '';
    if (frame.dataset.view === 'print') {
      const box = JSON.parse(frame.dataset.box);
      const per = box.height - 2 * box.margin;
      for (let n = 1, y = box.margin + per; y < height - box.margin; n++, y += per) {
        const mark = document.createElement('div');
        mark.style.top = `${y}px`;
        mark.textContent = `≈ page ${n + 1}`;
        breaks.append(mark);
      }
    }
  }

  // ---- A folder the person picks ----

  const TYPES = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
  async function dataUrl(file, path) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return `data:${TYPES[path.split('.').pop().toLowerCase()] || file.type || 'application/octet-stream'};base64,${btoa(bin)}`;
  }

  /** The kit's files among `files` (path to File): its folder may be the one chosen or one inside it. */
  function kitFiles(files) {
    const paths = [...files.keys()];
    const marker = paths.filter((p) => p.endsWith(`${P.templates}${P.layout}.mustache`) || p.endsWith(P.css)).sort((a, b) => a.length - b.length)[0];
    if (!marker) return null;
    const root = marker.endsWith(P.css) ? marker.slice(0, -P.css.length) : marker.slice(0, -`${P.templates}${P.layout}.mustache`.length);
    const out = new Map();
    for (const [p, f] of files) if (p.startsWith(root)) out.set(p.slice(root.length), f);
    return out;
  }

  async function readKit(name, all, live) {
    const files = kitFiles(all);
    if (!files) throw new Error(`${name} doesn't look like a kit: it has no ${P.css} or ${P.templates}${P.layout}.mustache.`);
    const next = { folder: name, live, text: {}, assets: {}, samples: [], problems: [] };
    const folderSamples = [];
    for (const [path, file] of files) {
      if (templateName(path) || path === P.css) next.text[path] = await file.text();
      else if (path.startsWith(THEME) && !path.endsWith('.css')) next.assets[path] = await dataUrl(file, path);
      else if (path.startsWith(P.samples) && path.endsWith('.json')) {
        try {
          folderSamples.push({ path, view: JSON.parse(await file.text()) });
        } catch (e) {
          next.problems.push(`${path}: ${e.message}`);
        }
      }
    }
    // Samples from the folder, matched to the kit's own by file so the choice survives; otherwise the kit's.
    next.samples = folderSamples.length
      ? folderSamples.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })).map(({ path, view }) => {
        const known = KIT.samples.find((s) => s.file === path);
        return { id: known ? known.id : path, kind: path.slice(P.samples.length).split('/')[0], about: known ? known.about : null, file: path, view };
      })
      : KIT.samples;
    return next;
  }

  async function walk(dir, prefix, out) {
    for await (const [name, handle] of dir.entries()) {
      if (name.startsWith('.') || out.size > 5000) continue;
      if (handle.kind === 'directory') await walk(handle, `${prefix}${name}/`, out);
      else out.set(`${prefix}${name}`, await handle.getFile());
    }
    return out;
  }
  const signature = (files) => [...files].map(([p, f]) => `${p}:${f.size}:${f.lastModified}`).sort().join('|');

  let watching = null;
  async function useFolder(name, files, live, handle) {
    try {
      kit = await readKit(name, files, live);
    } catch (e) {
      stopWatching();
      kit = { ...downloaded, problems: [e.message] };
    }
    drawList();
    draw();
    describeSource();
    if (live) {
      let last = signature(files);
      let busy = false;
      stopWatching();
      watching = setInterval(async () => {
        if (busy) return;
        busy = true;
        try {
          const now = await walk(handle, '', new Map());
          const sig = signature(now);
          if (sig !== last) {
            last = sig;
            kit = await readKit(name, now, true);
            drawList();
            draw();
            describeSource();
          }
        } catch (e) {
          stopWatching();
          kit = { ...kit, live: false, problems: [`Stopped watching ${name}: ${e.message}`] };
          draw();
          describeSource();
        } finally {
          busy = false;
        }
      }, 1000);
    }
  }
  function stopWatching() {
    if (watching) clearInterval(watching);
    watching = null;
  }

  function describeSource() {
    const time = new Date().toLocaleTimeString();
    $('source').textContent = kit.folder
      ? kit.live
        ? `Your folder ${kit.folder}: redrawn when you save a file. Last read ${time}.`
        : `Your folder ${kit.folder}, read at ${time}. Choose it again to see later changes.`
      : `The kit as downloaded: ${KIT.samples.length} samples. Press Use my folder… to see your edits.`;
    $('back').hidden = !kit.folder;
  }

  async function chooseFolder() {
    if (typeof window.showDirectoryPicker === 'function') {
      let dir;
      try {
        dir = await window.showDirectoryPicker({ id: 'buildtrack-kit', mode: 'read' });
      } catch (e) {
        if (e.name !== 'AbortError') $('pick').click();
        return;
      }
      await useFolder(dir.name, await walk(dir, '', new Map()), true, dir);
    } else $('pick').click();
  }

  $('pick').addEventListener('change', async () => {
    const list = [...$('pick').files];
    if (!list.length) return;
    const files = new Map(list.map((f) => [f.webkitRelativePath || f.name, f]));
    const name = (list[0].webkitRelativePath || '').split('/')[0] || 'folder';
    $('pick').value = '';
    await useFolder(name, files, false);
  });

  // ---- Controls ----

  const set = (change) => { change(); remember(); draw(); };

  $('folder').addEventListener('click', chooseFolder);
  $('back').addEventListener('click', () => {
    stopWatching();
    kit = downloaded;
    drawList();
    draw();
    describeSource();
  });
  for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => set(() => { state.view = b.dataset.view; }));
  for (const b of document.querySelectorAll('[data-width]')) b.addEventListener('click', () => set(() => { state.width = Number(b.dataset.width); }));
  $('data').addEventListener('click', () => set(() => { state.data = !state.data; }));
  $('print').addEventListener('click', () => $('doc').contentWindow && $('doc').contentWindow.print());
  $('doc').addEventListener('load', fit);
  window.addEventListener('resize', fit);
  window.addEventListener('hashchange', draw);

  function step(by) {
    const i = kit.samples.indexOf(current());
    const next = kit.samples[Math.min(kit.samples.length - 1, Math.max(0, i + by))];
    if (next) location.hash = encodeURIComponent(next.id);
  }
  const KEYS = {
    ArrowDown: () => step(1),
    j: () => step(1),
    ArrowUp: () => step(-1),
    k: () => step(-1),
    p: () => set(() => { state.view = state.view === 'print' ? 'screen' : 'print'; }),
    d: () => set(() => { state.data = !state.data; }),
  };
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !KEYS[e.key]) return;
    e.preventDefault();
    KEYS[e.key]();
  });

  drawList();
  draw();
  describeSource();
})();

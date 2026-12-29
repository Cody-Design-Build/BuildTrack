import { contextTools } from "./context.js";
const $ = (selector) => document.querySelector(selector);
const icons = {
  link: "M9 14l6-6M11 6l2-2a5 5 0 0 1 7 7l-3 3M13 18l-2 2a5 5 0 0 1-7-7l3-3",
  group: "M3 5h18M8 10h13M3 15h18M8 20h13",
  clip: "M20 11 11 20a6 6 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9",
  download: "M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5",
  print: "M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6Z",
  panel:
    "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16",
  x: "M6 6l12 12M18 6 6 18",
  plus: "M5 12h14M12 5v14",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6",
  pin: "M8 3h8m-7 0v7l-4 5h14l-4-5V3m-3 12v6",
  edit: "M14 5l5 5M4 20l5-1L21 7l-4-4L5 15Z",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
  list: "M3 6l2 2 4-5m3 3h9M3 16l2 2 4-5m3 3h9",
  mail: "M3 5h18v14H3zm0 1 9 7 9-7",
  notes: "M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  stop: "M6 6h12v12H6Z",
  check: "M4 12l5 5L20 6",
  reopen: "M4 4v6h6M4 10a8 8 0 1 1 1 7",
  chat: "M4 18V5h16v13H9l-5 3Z",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", icons[name]);
  svg.append(path);
  return svg;
}
for (const el of document.querySelectorAll("[data-icon]"))
  el.prepend(icon(el.dataset.icon));
const box = $("#message");
const mobile = matchMedia("(max-width: 740px)");
const drafts = new Map();
const dialog = $("dialog");
let workspaceId;
let selected = location.hash.slice(1) || null;
let sessions = [];
let settled = false;
let ready = false;
let busy = false;
let request = 0;
let timer;
let previousMessages = "";
let previousRail = "";
let tabMatchesSelection = true;
const current = () => sessions.find((s) => s.id === selected);
const key = () => "cdb.draft." + workspaceId + "." + (selected ?? "new");
// Files stay in this tab's memory until their message is accepted.
const attachments = new Map();
const choices = new Map();
const skill = $("#skill");
const picker = $("#files");
const pending = () => attachments.get(selected) ?? [];
// Authenticate each snapshot before restoring private drafts or painting a transcript.
let leaving = false;
let employee = null;
const account =
  "BroadcastChannel" in window ? new BroadcastChannel("cdb.auth") : null;
function leave(destination) {
  if (leaving) return;
  leaving = true;
  request++;
  clearTimeout(timer);
  ready = false;
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  document.body.hidden = true;
  document.title = "BuildTrack Agent";
  sessions = [];
  drafts.clear();
  attachments.clear();
  choices.clear();
  previousMessages = previousRail = "";
  box.value = $("#name").value = $("#search").value = "";
  for (const id of [
    "#messages",
    "#originals",
    "#sessions",
    "#attachments",
    "#printout",
    "#title",
    "#identity",
  ]) {
    $(id).replaceChildren();
  }
  try {
    sessionStorage.clear();
  } catch {
    /* Storage may be unavailable. */
  }
  location.replace(destination);
}
if (account)
  account.onmessage = (e) => leave(e.data === "changed" ? "/" : "/login");
window.addEventListener("pagehide", () => {
  document.body.hidden = true;
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});

const settings = $("#skillSettings");
const catalogRows = $("#catalogRows");
const filterCatalog = $("#filterCatalog");
let reviewerIdentity;
async function checkAdmin() {
  try {
    const response = await fetch("/auth/me", { cache: "no-store" });
    if (!response.ok) return;
    const me = await response.json();
    if (!leaving && me.username === employee) reviewerIdentity = me.actor;
    $("#manageSkills").hidden =
      leaving || me.username !== employee || me.manageCatalog !== true;
  } catch {
    $("#manageSkills").hidden = true;
  }
}
const draftEditor = $("#draftEditor");
function clearDrafts() {
  $("#reviews").replaceChildren();
  $("#releaseLog").hidden = true;
  $("#releaseLog div").replaceChildren();
  $("#privateDrafts").hidden = true;
  $("#draftList").replaceChildren();
  $("#newDraft").onclick = null;
  $("#conversationSkill").onclick = null;
}
function draftControls(actor, drafts, release) {
  async function change(op, id, revision) {
    if (
      !confirm(
        op === "restore"
          ? "Restore the entire company library to this revision?"
          : op === "disable"
            ? "Disable this skill and its dependent procedures and starters for everyone?"
            : "Publish this tested revision for everyone?",
      )
    )
      return;
    try {
      const res = await fetch("/api/admin/drafts/" + op, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-BuildTrack-User": actor,
        },
        body: JSON.stringify({ head: release.head, id, revision }),
      });
      checkSession(res);
      if (!res.ok || res.headers.get("X-Employee") !== employee) throw Error();
      draftEditor.close();
      settings.close();
      $("#manageSkills").click();
    } catch {
      $(draftEditor.open ? "#draftStatus" : "#catalogStatus").textContent =
        "Release failed. Reopen Settings and verify access and revision.";
    }
  }
  if (release?.enabled) {
    $("#releaseLog").hidden = false;
    for (const item of release.history) {
      const b = document.createElement("button");
      b.textContent =
        (item.revision === release.head ? "Current · " : "Restore · ") +
        item.revision.slice(0, 10) +
        " · " +
        item.summary +
        (item.time ? " · " + new Date(item.time).toLocaleString() : "");
      b.disabled = item.revision === release.head;
      b.onclick = () => change("restore", item.revision);
      $("#releaseLog div").append(b);
    }
  }
  const list = $("#draftList");
  $("#privateDrafts").hidden = false;
  function draw() {
    list.replaceChildren(
      ...drafts.map((d) => {
        const b = document.createElement("button");
        b.textContent = d.id + " · v" + d.revision;
        b.onclick = () => edit(d.id);
        return b;
      }),
    );
  }
  function edit(id = "", source = "") {
    const current = drafts.find((d) => d.id === id);
    const revision = current?.revision ?? 0;
    const form = $("#draftForm"),
      name = $("#draftId"),
      text = $("#draftText"),
      file = $("#draftFile"),
      status = $("#draftStatus"),
      version = $("#draftVersion");
    const controller = new AbortController();
    const { signal } = controller;
    let loading = false;
    let savedText = current ? "" : source;
    const preview = $("#draftPreview");
    const updatePreview = () => {
      preview.textContent = text.value;
    };
    const publish = $("#publishDraft"),
      test = $("#testDraft"),
      result = $("#testResult");
    test.hidden = !current;
    publish.hidden = true;
    result.textContent = "";
    text.oninput = () => {
      updatePreview();
      publish.hidden = true;
      result.textContent = "";
    };
    test.onclick = async () => {
      if (!current || text.value !== savedText) {
        status.textContent =
          "Save and reopen the latest revision before testing.";
        return;
      }
      lock(true);
      publish.hidden = true;
      try {
        const data = await request("/test", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-BuildTrack-User": actor,
          },
          body: JSON.stringify({ id, revision }),
        });
        if (signal.aborted) return;
        status.textContent =
          "Revision " +
          revision +
          " reached the offline model. No tools ran. Review the effective instructions below for accuracy.";
        result.textContent =
          (data.overlap?.length
            ? "Similar skill names: " + data.overlap.join(", ") + "\n\n"
            : "") + data.guidance;
        publish.hidden = !release?.enabled || data.head !== release.head;
      } catch {
        if (!signal.aborted)
          status.textContent =
            "Test unavailable. Check the approved inventory, dependencies and latest revision.";
      } finally {
        if (!signal.aborted) lock(false);
      }
    };
    publish.onclick = () => change("publish", id, revision);
    const discard = () =>
      text.value === savedText ||
      confirm("Discard unsaved changes to this draft?");

    const lock = (value) => {
      loading = value;
      for (const control of form.elements) control.disabled = value;
    };
    form.reset();
    name.value = id;
    name.readOnly = !!id;
    text.value = current ? "" : source;
    updatePreview();
    status.textContent = "";
    $("#draftHistory").hidden = !current;
    version.max = String(revision);
    version.value = current ? String(revision) : "";
    draftEditor.oncancel = (e) => {
      if (loading || !discard()) e.preventDefault();
    };
    $("#cancelDraft").onclick = () => {
      if (discard()) draftEditor.close();
    };
    draftEditor.onclose = () => {
      controller.abort();
      lock(false);
      form.reset();
      preview.textContent = "";
      result.textContent = "";
      test.onclick = publish.onclick = null;
      preview.parentElement.open = false;
      text.oninput =
        form.onsubmit =
        file.onchange =
        $("#loadVersion").onclick =
          null;
    };
    draftEditor.showModal();
    async function request(path, options = {}) {
      const response = await fetch("/api/admin/drafts" + path, {
        ...options,
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        cache: "no-store",
      });
      checkSession(response);
      if (response.status === 409)
        throw Error(
          "A newer draft exists. Copy your changes and reopen Settings.",
        );
      if (!response.ok || response.headers.get("X-Employee") !== employee)
        throw Error("Draft unavailable. Check access or reopen Settings.");
      return response.json();
    }
    async function replace(load, latest = false) {
      lock(true);
      status.textContent = "Loading…";
      try {
        const markdown = await load();
        if (signal.aborted) return;
        if (
          !markdown.trim() ||
          markdown.includes("\0") ||
          new Blob([markdown]).size > 65536
        )
          throw Error("Choose a nonempty Markdown file up to 64 KiB.");
        text.value = markdown;
        publish.hidden = true;
        result.textContent = "";
        if (latest) savedText = markdown;
        updatePreview();
        status.textContent = revision
          ? "Saving creates revision " + (revision + 1) + "."
          : "";
      } catch (e) {
        if (!signal.aborted) status.textContent = e.message;
      } finally {
        if (!signal.aborted) lock(false);
      }
    }
    function restore() {
      if (!version.value || !version.reportValidity()) return;
      if (!discard()) return;
      return replace(
        async () => (await request("/" + id + "/" + version.value)).markdown,
        Number(version.value) === revision,
      );
    }
    $("#loadVersion").onclick = restore;
    const folder = $("#draftFolder"),
      upstream = $("#upstream"),
      diff = $("#upstreamDiff");
    function stage(body) {
      return request("/stage", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-BuildTrack-User": actor,
        },
        body: JSON.stringify(body),
      });
    }
    upstream.hidden = !release?.enabled || !id;
    upstream.onclick = async () => {
      const revision = prompt(
        "Full commit SHA from the company repository’s fetched main branch",
      );
      if (!revision || !discard()) return;
      lock(true);
      try {
        const data = await stage({ id, revision });
        if (signal.aborted) return;
        diff.textContent = data.diff || "No changes from the current release.";
        if (data.diff) {
          const accept = document.createElement("button");
          accept.type = "button";
          accept.textContent = "Replace editor with this revision";
          accept.onclick = () => {
            if (discard()) void replace(async () => data.markdown);
          };
          diff.append(accept);
        }
      } catch {
        status.textContent = "Check the approved skill ID and fetched commit.";
      } finally {
        if (!signal.aborted) lock(false);
      }
    };
    folder.onchange = () => {
      const files = Array.from(folder.files);
      folder.value = "";
      if (!files.length || !discard()) return;
      return replace(async () => {
        const entries = files.filter((f) => f.name === "SKILL.md");
        if (
          files.length > 64 ||
          files.reduce((n, f) => n + f.size, 0) > 524288 ||
          entries.length !== 1 ||
          files.some(
            (f) =>
              f.size > 65536 ||
              f.webkitRelativePath.length > 240 ||
              !/^([a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_-]+\.md$/.test(
                f.webkitRelativePath,
              ),
          )
        )
          throw Error("Choose a Markdown-only folder with one SKILL.md.");
        return new TextDecoder("utf8", { fatal: true }).decode(
          await entries[0].arrayBuffer(),
        );
      });
    };
    draftEditor.addEventListener(
      "close",
      () => {
        diff.replaceChildren();
        folder.onchange = upstream.onclick = null;
      },
      { once: true },
    );
    file.onchange = () => {
      const f = file.files[0];
      if (!f) return;
      file.value = "";
      if (!discard()) return;
      return replace(async () => {
        if (/\.zip$/i.test(f.name) && f.size <= 262144) {
          const bytes = new Uint8Array(await f.arrayBuffer());
          try {
            return (await stage({ archive: bytes.toBase64() })).markdown;
          } catch {
            throw Error(
              "Use a Markdown-only ZIP with one SKILL.md (256 KiB maximum).",
            );
          }
        }
        if (!/\.md$/i.test(f.name) || f.size > 65536)
          throw Error("Choose a .md file up to 64 KiB.");
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await f.arrayBuffer(),
        );
      });
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (loading) return;
      if (
        !text.value.trim() ||
        text.value.includes("\0") ||
        new Blob([text.value]).size > 65536
      ) {
        status.textContent = "Enter Markdown up to 64 KiB.";
        return;
      }
      lock(true);
      try {
        const saved = await request("", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-BuildTrack-User": actor,
          },
          body: JSON.stringify({
            id: name.value,
            revision,
            markdown: text.value,
          }),
        });
        if (signal.aborted) return;
        if (current) Object.assign(current, saved);
        else drafts.unshift(saved);
        draw();
        $("#catalogStatus").textContent =
          "Saved " +
          saved.id +
          " · private revision " +
          saved.revision +
          ". Company skills unchanged.";
        draftEditor.close();
      } catch (e) {
        if (!signal.aborted) status.textContent = e.message;
      } finally {
        if (!signal.aborted) lock(false);
      }
    };
    if (current) void restore();
  }
  $("#newDraft").onclick = () => edit();
  draw();
  edit.disable = (id) => change("disable", id);
  return edit;
}
let inspection;
$("#closeCatalog").onclick = () => settings.close();
settings.onclose = () => {
  if (settings.open) return;
  clearDrafts();
  inspection?.abort();
  catalogRows.replaceChildren();
  filterCatalog.value = "";
  filterCatalog.oninput = null;
};
$("#manageSkills").onclick = async () => {
  clearDrafts();
  inspection?.abort();
  catalogRows.replaceChildren();
  filterCatalog.value = "";
  filterCatalog.oninput = null;
  const status = $("#catalogStatus");
  status.textContent = "Checking access…";
  filterCatalog.disabled = true;
  settings.showModal();
  const request = new AbortController();
  inspection = request;
  try {
    const response = await fetch("/api/admin/catalog", {
      cache: "no-store",
      signal: request.signal,
    });
    checkSession(response);
    if (!response.ok || response.headers.get("X-Employee") !== employee)
      throw Error();
    const {
      skills,
      workflows,
      excluded,
      revision,
      actor,
      drafts,
      release,
      reviews = [],
    } = await response.json();
    if (request.signal.aborted || leaving || !settings.open) return;
    status.textContent = "Company procedures · Published snapshot " + revision;
    const edit = actor && drafts ? draftControls(actor, drafts, release) : null;
    for (const item of reviews) {
      const row = document.createElement("details"),
        summary = document.createElement("summary"),
        body = document.createElement("pre");
      summary.textContent = "Review · " + item.workflow.title;
      body.textContent = JSON.stringify(item.workflow, null, 2);
      row.append(summary, body);
      const copy = document.createElement("button");
      copy.textContent = "Edit a private copy";
      copy.onclick = () => editRecipe(item.workflow);
      row.append(copy);
      const preview = document.createElement("button");
      preview.textContent = "Try in composer";
      preview.onclick = () => {
        settings.close();
        select(null);
        startWorkflow(item.workflow);
      };
      row.append(preview);
      for (const action of ["approve", "decline"]) {
        const b = document.createElement("button");
        b.textContent = action === "approve" ? "Publish to company" : "Decline";
        b.disabled = action === "approve" && !release?.enabled;
        b.onclick = async () => {
          const feedback = prompt(
            "Optional feedback for the author. Choose OK to " +
              action +
              " this snapshot.",
          );
          if (feedback === null) return;
          try {
            const res = await fetch("/api/admin/reviews", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-BuildTrack-User": actor,
              },
              body: JSON.stringify({
                action,
                feedback,
                id: item.id,
                head: release.head,
              }),
            });
            checkSession(res);
            if (!res.ok) throw Error();
            settings.close();
            $("#manageSkills").click();
          } catch {
            status.textContent =
              "Review unavailable. Reopen Settings and check for changes.";
          }
        };
        row.append(b);
      }
      $("#reviews").append(row);
    }
    $("#conversationSkill").hidden = !current()?.messages.some(
      (m) => m.role === "assistant",
    );
    $("#conversationSkill").onclick = () => {
      const reply = current()?.messages.findLast((m) => m.role === "assistant");
      if (
        reply &&
        reply.text.length <= 65536 &&
        confirm(
          "Copy the latest reply into a private skill draft? Remove names, examples and confidential data before saving.",
        )
      )
        edit("", reply.text);
    };
    const groups = [
      [
        "Skills",
        skills.map((s) => {
          const affected = workflows.filter((w) =>
            (w.skills ?? [w.skill]).some(
              (id) =>
                id === s.id ||
                skills
                  .find((item) => item.id === id)
                  ?.dependencies.includes(s.id),
            ),
          );
          return [
            s.title,
            [
              s.description,
              "ID: " + s.id,
              "Dependencies: " + (s.dependencies.join(", ") || "None"),
              "References: " + (s.references.join(", ") || "None"),
              "Used by: " + (affected.map((w) => w.title).join(", ") || "None"),
              "Effective instructions",
              s.instructions,
            ].join("\n\n"),
            s,
          ];
        }),
      ],
      [
        "Workflows",
        workflows.map((w) => [
          w.title,
          [
            w.description,
            "ID: " + w.id,
            "Skills: " + (w.skills?.join(", ") || w.skill || "Auto"),
            w.context ? "Needs a linked job" : "",
            w.requires ? "Needs live BuildTrack" : "",
            w.inputs?.join(", "),
            w.prompt,
          ]
            .filter(Boolean)
            .join("\n\n"),
        ]),
      ],
      [
        "Unavailable",
        excluded.map((item) => [item.id || "Catalog", item.reason]),
      ],
    ];
    function renderCatalog() {
      const query = filterCatalog.value.toLowerCase().trim();
      catalogRows.replaceChildren();
      for (const [title, items] of groups) {
        const matches = items.filter((row) =>
          row.slice(0, 2).join(" ").toLowerCase().includes(query),
        );
        if (!matches.length) continue;
        const heading = document.createElement("h3");
        heading.textContent = title + " (" + matches.length + ")";
        catalogRows.append(heading);
        for (const [name, content, skill] of matches) {
          const row = document.createElement("details");
          const summary = document.createElement("summary");
          summary.textContent = name;
          const body = document.createElement("pre");
          body.textContent = content;
          row.append(summary);
          if (edit && skill) {
            const start = document.createElement("button");
            start.textContent = "Edit private draft";
            start.onclick = () => edit(skill.id, skill.source);
            row.append(start);
            if (release?.enabled) {
              const disable = document.createElement("button");
              disable.textContent = "Disable";
              disable.onclick = () => edit.disable(skill.id);
              row.append(disable);
            }
          }
          row.append(body);
          row.open = title === "Unavailable";
          catalogRows.append(row);
        }
      }
      if (!catalogRows.childElementCount)
        catalogRows.textContent = "No matching entries.";
    }
    filterCatalog.disabled = false;
    filterCatalog.oninput = renderCatalog;
    renderCatalog();
  } catch {
    if (!request.signal.aborted)
      status.textContent =
        "Catalog unavailable. Check your administrator access and try again.";
  }
};
$("#logout").onclick = async () => {
  const logout = $("#logout");
  logout.disabled = true;
  logout.textContent = "Signing out…";
  try {
    const response = await fetch("/auth/logout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workspace": workspaceId,
      },
      body: "{}",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok && response.status !== 401) throw new Error();
    account?.postMessage("signed-out");
    leave("/login");
  } catch {
    logout.disabled = false;
    logout.textContent = "Retry sign out";
    logout.title = "Unable to sign out. Check your connection and retry.";
  }
};

function checkSession(response) {
  if (response.status === 401) leave("/login");
  if (leaving) throw new Error("Signed out.");
}

function button(label, glyph, action) {
  const el = document.createElement("button");
  el.type = "button";
  el.setAttribute("aria-label", label);
  el.title = label;
  el.append(icon(glyph));
  el.onclick = action;
  return el;
}
$("#attach").onclick = () => picker.click();
picker.onchange = () => {
  const added = Array.from(picker.files);
  picker.value = "";
  const list = pending().concat(
    added.map((file) => ({
      file,
      page: /\.pdf$/i.test(file.name) ? 1 : undefined,
    })),
  );
  let error = "";
  if (list.length > 3) error = "Choose up to 3 files per message.";
  else if (
    list.some(({ file }) => !/\.(jpe?g|png|heic|heif|pdf)$/i.test(file.name))
  )
    error = "Choose a JPEG, PNG, HEIC, HEIF or PDF file.";
  else if (list.some(({ file }) => !file.size))
    error = "One of the files is empty. Choose another file.";
  else if (
    list.reduce((sum, { file }) => sum + file.size, 0) >
    12 * 1024 * 1024
  )
    error = "Choose smaller files. The combined limit is 12 MiB.";
  show($("#notice"), error);
  if (error) return;
  attachments.set(selected, list);
  renderFiles();
  controls();
};
function renderFiles() {
  $("#attachments").replaceChildren(
    ...pending().map((entry) => {
      const row = document.createElement("div");
      row.className = "attachment";
      const name = document.createElement("span");
      name.textContent = entry.file.name;
      name.title = entry.file.name;
      row.append(icon("notes"), name);
      if (entry.page !== undefined) {
        const label = document.createElement("label");
        label.textContent = "Page ";
        const input = document.createElement("input");
        input.type = "number";
        input.min = "1";
        input.max = "9999";
        input.required = true;
        input.value = entry.page;
        input.setAttribute("aria-label", "Page for " + entry.file.name);
        input.onkeydown = (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (input.reportValidity()) box.focus();
          }
        };
        input.oninput = () => {
          entry.page = input.valueAsNumber;
          show($("#notice"), "");
        };
        label.append(input);
        row.append(label);
      }
      row.append(
        button("Remove " + entry.file.name, "x", () => {
          attachments.set(
            selected,
            pending().filter((item) => item !== entry),
          );
          renderFiles();
          controls();
          show($("#notice"), "");
          $("#attach").focus();
        }),
      );
      return row;
    }),
  );
}
async function encodeFile({ file, page }) {
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () =>
      reject(
        new Error("Could not read " + file.name + ". Choose the file again."),
      );
    reader.readAsDataURL(file);
  });
  return { name: file.name, data, page };
}
skill.onchange = () => choices.set(selected, skill.value);
let catalogSignature;
let personal = [],
  company = [],
  starterRevision,
  submission;
const library = $("#library"),
  recipe = $("#recipe");
function editRecipe(item = {}, proposal) {
  const form = $("#recipe form"),
    alert = $("#recipe [role=alert]");
  const field = (name) => form.elements.namedItem(name);
  form.reset();
  alert.textContent = "";
  field("skill").replaceChildren(
    ...Array.from(skill.options, (o) => new Option(o.text, o.value)),
  );
  function fill(w) {
    for (const key of [
      "title",
      "description",
      "prompt",
      "review",
      "completion",
      "skill",
    ])
      field(key).value = w[key] || "";
    field("inputs").value = (w.inputs || []).join("\n");
    field("favorite").checked = !!w.favorite;
    if (w.skill && !field("skill").value)
      alert.textContent =
        "Required skill unavailable. Select a replacement before saving.";
  }
  fill(item);
  const values = () => ({
    ...Object.fromEntries(new FormData(form)),
    favorite: field("favorite").checked,
    inputs: field("inputs")
      .value.split("\n")
      .map((x) => x.trim())
      .filter(Boolean),
  });
  const submit = $("#submitRecipe");
  submit.hidden = !reviewerIdentity;
  const share = $("#copyRecipe");
  share.hidden = !reviewerIdentity;
  share.onclick = () => {
    const code = window.prompt(
      "Enter your coworker’s one-time invitation code.",
    );
    if (code?.trim()) void previewShare(code.trim());
  };
  submit.onclick = () => previewShare();
  async function previewShare(code) {
    if (!form.reportValidity()) return;
    const {
      title,
      description,
      prompt: steps,
      review,
      completion,
      inputs,
      skill,
    } = values();
    const prompt = [
      steps,
      review && "Review: " + review,
      completion && "Done when: " + completion,
    ]
      .filter(Boolean)
      .join("\n");
    const snapshot = {
      title: title.trim(),
      prompt: prompt.trim(),
      inputs,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(skill ? { skill } : {}),
    };
    const preview = $("#sharePreview");
    $("#shareTitle").textContent = code
      ? "Share a private copy"
      : "Submit for company review";
    $("#sharePreview p").textContent = code
      ? "Only the holder of this invitation will receive the fields below. Confirm the code with your coworker. Remove business details and credentials."
      : "Admins will receive the fields below. Approval makes them available to all employees. Check for job details, names and credentials.";
    $("#sharePreview pre").textContent =
      (code ? "Invitation " + code + "\n" : "") +
      JSON.stringify(snapshot, null, 2);
    const approved = await new Promise((resolve) => {
      preview.returnValue = "";
      $("#cancelShare").onclick = () => preview.close("cancel");
      $("#confirmShare").onclick = () => preview.close("submit");
      preview.onclose = () => {
        $("#sharePreview pre").textContent = "";
        resolve(preview.returnValue === "submit");
      };
      preview.showModal();
    });
    if (!approved) return;
    submit.disabled = share.disabled = true;
    try {
      const res = await fetch(code ? "/api/copies" : "/api/reviews", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-BuildTrack-User": reviewerIdentity,
        },
        body: JSON.stringify(code ? { code, workflow: snapshot } : snapshot),
      });
      checkSession(res);
      if (!res.ok)
        throw Error(
          (await res.json()).error ||
            "Check access and remove confidential information.",
        );
      alert.textContent = code
        ? "Copy available to your coworker. Ask them to reopen Workflows before the invitation expires."
        : "Submitted for company review. Your private workflow is unchanged.";
    } catch (e) {
      alert.textContent = e.message;
    } finally {
      submit.disabled = share.disabled = false;
    }
  }
  $("#cancelRecipe").onclick = () => recipe.close();
  $("#deleteRecipe").hidden = !item.id;
  async function save(action) {
    if (form.dataset.pending) return;
    form.dataset.pending = "yes";
    try {
      await post("workflows", {
        ...values(),
        action,
        proposal,
        id: item.id,
        revision: item.revision,
        source: item.source,
      });
      recipe.close();
      await refresh();
      drawLibrary();
    } catch (e) {
      alert.textContent = e.message;
    } finally {
      delete form.dataset.pending;
    }
  }
  $("#deleteRecipe").onclick = () => {
    if (
      confirm(
        "Delete this private workflow? Existing conversations will remain.",
      )
    )
      void save("delete");
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    void save("save");
  };
  $("#exportRecipe").onclick = () => {
    const { prompt, ...meta } = values();
    download(
      new Blob(
        [
          "<!-- CDB workflow " +
            JSON.stringify(meta)
              .replaceAll("<", "\\u003c")
              .replaceAll(">", "\\u003e") +
            " -->\n" +
            prompt,
        ],
        { type: "text/markdown" },
      ),
      "workflow.md",
    );
  };
  $("#importWorkflow").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      if (f.size > 32768 || !f.name.toLowerCase().endsWith(".md"))
        throw Error();
      const raw = new TextDecoder("utf8", { fatal: true }).decode(
        await f.arrayBuffer(),
      );
      if (!recipe.open || e.target.files[0] !== f) return;
      const match = raw.match(/^<!-- CDB workflow (.*) -->\r?\n/);
      const meta = match
        ? JSON.parse(match[1])
        : { title: f.name.slice(0, -3) };
      if (raw.includes("\0") || raw.slice(match?.[0].length || 0).length > 4000)
        throw Error();
      fill({ ...meta, prompt: raw.slice(match?.[0].length || 0) });
    } catch {
      alert.textContent =
        "Choose a UTF-8 Markdown workflow with up to 4,000 instruction characters.";
    }
  };
  recipe.showModal();
}
function drawLibrary() {
  const rows = $("#workflowRows"),
    query = $("#findWorkflow").value.trim().toLowerCase();
  rows.replaceChildren();
  $("#fromConversation").hidden = !current();
  function button(parent, title, fn) {
    const b = document.createElement("button");
    b.textContent = title;
    b.onclick = fn;
    parent.append(b);
  }
  for (const [group, items] of [
    ["Favorites", personal.filter((w) => w.favorite)],
    ["My workflows", personal.filter((w) => !w.favorite)],
    ["Company workflows", company],
  ]) {
    const h = document.createElement("h3");
    h.textContent = group;
    rows.append(h);
    for (const w of items) {
      if (
        ![w.title, w.description, w.prompt]
          .join(" ")
          .toLowerCase()
          .includes(query)
      )
        continue;
      const row = document.createElement("section"),
        title = document.createElement("strong");
      title.textContent = w.title + (w.revision ? " · v" + w.revision : "");
      row.append(title);
      const description = document.createElement("p");
      description.textContent = w.description || w.prompt.slice(0, 140);
      row.append(description);
      if (w.source) {
        const [id, revision] = w.source.split("@");
        const upstream = [...personal, ...company].find(
          (entry) => entry.id === id,
        );
        if (
          upstream &&
          String(upstream.revision ?? upstream.companyRevision) !== revision
        )
          row.append("Source updated. Your copy is unchanged. ");
      }
      if (
        (!w.skill ||
          Array.from(skill.options).some((o) => o.value === w.skill)) &&
        (!w.requires || liveAccess) &&
        (!w.context || linkedJob)
      )
        button(row, "Start", () => {
          library.close();
          if (selected) select(null);
          startWorkflow(w);
        });
      else row.append("Required context or skill unavailable. ");
      if (w.revision) button(row, "Edit", () => editRecipe(w));
      if (!w.requires && !w.context)
        button(row, "Make a copy", () =>
          editRecipe({
            ...w,
            id: undefined,
            revision: undefined,
            source: w.id + "@" + (w.revision || w.companyRevision),
          }),
        );
      rows.append(row);
    }
  }
  const history = sessions.filter((s) => s.workflowRun);
  if (history.length) {
    const h = document.createElement("h3");
    h.textContent = "Run history";
    rows.append(h);
  }
  for (const s of history) {
    const r = s.workflowRun;
    if (!r.title.toLowerCase().includes(query)) continue;
    button(
      rows,
      r.title +
        " · v" +
        r.revision +
        " · " +
        r.outcome +
        " · " +
        new Date(r.started).toLocaleDateString(),
      () => {
        library.close();
        select(s.id);
      },
    );
  }
}
$("#workflows").onclick = async () => {
  drawer(false);
  $("#findWorkflow").value = "";
  drawLibrary();
  library.showModal();
  const decisions = $("#decisions");
  decisions.replaceChildren();
  if (!reviewerIdentity) return;
  const invite = $("#inviteCopy"),
    notice = $("#inviteCode"),
    copies = $("#copies");
  invite.hidden = false;
  copies.replaceChildren();
  invite.onclick = async () => {
    if (
      (notice.textContent || copies.childElementCount) &&
      !confirm("Replace your previous invitation and any unsaved copy?")
    )
      return;
    try {
      const res = await fetch("/api/invite", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-BuildTrack-User": reviewerIdentity,
        },
        body: "{}",
      });
      checkSession(res);
      if (!res.ok) throw Error();
      copies.replaceChildren();
      notice.textContent =
        "Give this one-time code to your coworker. Reopen Workflows and save the copy within 15 minutes. " +
        (await res.json()).code;
    } catch {
      notice.textContent = "Invitation unavailable.";
    }
  };
  try {
    const inbox = await fetch("/api/copies", { cache: "no-store" });
    checkSession(inbox);
    if (inbox.ok && inbox.headers.get("X-Employee") === employee) {
      for (const copy of await inbox.json()) {
        notice.textContent = "";
        const b = document.createElement("button");
        b.textContent =
          "Inspect copy from " + copy.sender + " · " + copy.workflow.title;
        b.onclick = () => editRecipe(copy.workflow);
        copies.append(b);
      }
    }
    const res = await fetch("/api/reviews", { cache: "no-store" });
    checkSession(res);
    if (!res.ok || res.headers.get("X-Employee") !== employee) return;
    const items = await res.json();
    decisions.replaceChildren(
      ...items.map((item) => {
        const p = document.createElement("p");
        p.textContent =
          item.title +
          " · " +
          item.status +
          (item.feedback ? " · " + item.feedback : "");
        return p;
      }),
    );
  } catch {
    decisions.textContent = "Review history unavailable.";
  }
};
$("#closeLibrary").onclick = () => library.close();
$("#findWorkflow").oninput = drawLibrary;
$("#createWorkflow").onclick = () => editRecipe();
$("#fromConversation").onclick = () => {
  if (!current() || busy || current().running) return;
  if (box.value.trim()) {
    window.alert("Finish your current message before asking for a workflow.");
    return;
  }
  library.close();
  box.value =
    "Use create_workflow to propose the reusable steps from this conversation. Preserve deadlines and review points. Replace job, customer and document details with input labels. Exclude names, record IDs, examples, links, credentials and attachments. Stop at private drafts.";
  box.oninput();
  box.focus();
};
$("#reviewWorkflow").onclick = () => {
  const s = current();
  if (s?.proposal) editRecipe(s.proposal, s.id);
};
let starterId;
let liveAccess = false,
  linkedJob = false;
let starters = [];
function showStarters() {
  $("#ideas").replaceChildren(
    ...starters
      .filter(
        ({ w }) => (!w.requires || liveAccess) && (!w.context || linkedJob),
      )
      .map(({ button }) => button),
  );
}
function startWorkflow(w) {
  if (busy || selected) return;
  const start = box.selectionStart,
    end = box.selectionEnd;
  const original = box.value;
  function insert(prompt) {
    if (
      busy ||
      selected ||
      original !== box.value ||
      (w.context && !linkedJob) ||
      (w.requires && !liveAccess)
    )
      return "The draft or context changed. Cancel and try again.";
    if (original.length - end + start + prompt.length > box.maxLength)
      return "Shorten the draft or inputs before inserting.";
    starterId = w.id;
    starterRevision = w.revision ?? w.companyRevision;
    submission = w.id ? crypto.randomUUID() : undefined;
    skill.value = w.skill || "";
    skill.onchange();
    box.setRangeText(prompt, start, end, "end");
    box.oninput();
  }
  const instructions = [
    w.prompt,
    w.review && "Review: " + w.review,
    w.completion && "Done when: " + w.completion,
  ]
    .filter(Boolean)
    .join("\n");
  if (!w.inputs?.length) {
    const error = insert(instructions);
    if (error) show($("#notice"), error);
    box.focus();
    return;
  }
  const modal = $("#workflowInputs");
  const form = modal.querySelector("form");
  const alert = modal.querySelector('[role="alert"]');
  alert.hidden = true;
  $("#workflowTitle").textContent = w.title;
  const fields = w.inputs.map((label) => {
    const field = document.createElement("label");
    const input = document.createElement("input");
    input.maxLength = 500;
    field.append(label, input);
    return field;
  });
  $("#workflowFields").replaceChildren(...fields);
  form.querySelector('button[type="button"]').onclick = () => modal.close();
  modal.onclose = () => {
    form.onsubmit = null;
    $("#workflowFields").replaceChildren();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const lines = fields.flatMap((field, i) => {
      const value = field.querySelector("input").value.trim();
      return value ? [w.inputs[i] + ": " + value] : [];
    });
    const error = insert(
      [instructions, lines.join("\n")].filter(Boolean).join("\n\n"),
    );
    if (error) {
      alert.textContent = error;
      alert.hidden = false;
      return;
    }
    modal.close();
    box.focus();
  };
  modal.showModal();
}
function catalog({
  skills = [],
  workflows = [],
  personal: mine = [],
  skillDiscovery = false,
}) {
  personal = mine;
  company = workflows;
  workflows = [
    ...mine.filter(
      (w) => w.favorite && (!w.skill || skills.some((s) => s.id === w.skill)),
    ),
    ...workflows,
  ];
  const signature = JSON.stringify([skills, workflows, skillDiscovery]);
  if (catalogSignature === signature) return;
  catalogSignature = signature;
  skill.replaceChildren(
    new Option(skillDiscovery ? "Auto" : "No skill", ""),
    ...skills.map((s) => new Option(s.title, s.id)),
  );
  skill.hidden = !skills.length;
  skill.value = choices.get(selected) || "";
  starters = workflows.map((w, i) => {
    const b = document.createElement("button");
    if (w.description) b.title = w.description;
    b.append(icon(["mail", "list", "notes"][i % 3]), w.title);
    b.onclick = () => startWorkflow(w);
    return { w, button: b };
  });
  showStarters();
}
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
async function original(id, file) {
  try {
    const blob = await post("file", { id, file: file.id });
    if (!leaving) download(blob, file.name);
  } catch (error) {
    show($("#notice"), error.message);
  }
}
function renderMessage(row, m, id, complete) {
  const signature = JSON.stringify([id, m, complete]);
  if (row.signature === signature) return;
  row.signature = signature;
  row.className = m.role;
  row.replaceChildren(m.text);
  if (m.skill) {
    const badge = document.createElement("small");
    badge.textContent =
      Array.from(skill.options).find((o) => o.value === m.skill)?.text ||
      m.skill;
    row.prepend(badge);
  }
  for (const file of m.files ?? []) {
    row.append(fileButton(id, file));
  }
  if (m.role !== "assistant" || !complete || !m.text) return;
  const save = button("Download response as text", "download", () => {
    download(
      new Blob([m.text], { type: "text/plain;charset=utf-8" }),
      "BuildTrack response.txt",
    );
  });
  save.className = "export";
  const print = button("Print response", "print", () => {
    $("#printout").textContent = m.text;
    window.print();
  });
  print.className = "print";
  const bar = document.createElement("div");
  bar.className = "exports";
  bar.append(save, print);
  row.append(bar);
}
window.addEventListener("afterprint", () => $("#printout").replaceChildren());

function writeDraft(k, value) {
  drafts.set(k, value);
  try {
    if (value) sessionStorage.setItem(k, value);
    else sessionStorage.removeItem(k);
  } catch {
    /* Keep the in-memory draft if storage is blocked. */
  }
}
function restoreDraft() {
  renderFiles();
  skill.value = choices.get(selected) || "";
  box.value = drafts.get(key()) ?? "";
  try {
    if (!drafts.has(key())) box.value = sessionStorage.getItem(key()) ?? "";
  } catch {
    /* Memory only. */
  }
  sizeBox();
}
function sizeBox() {
  box.rows = 2;
  box.rows = Math.min(
    7,
    Math.max(
      2,
      Math.round(
        (box.scrollHeight - 2) / parseFloat(getComputedStyle(box).lineHeight),
      ),
    ),
  );
}
function drawer(open) {
  $("#apps").hidePopover();
  const active = mobile.matches && open;
  document.body.classList.toggle("drawer", active);
  $("#shade").hidden = !active;
  $("main").inert = active;
  $("aside").inert = mobile.matches
    ? !active
    : document.body.classList.contains("collapsed");
  $("#menu").setAttribute("aria-expanded", String(!$("aside").inert));
  if (active) $("#close").focus();
}
mobile.onchange = () => drawer(false);
drawer(false);
$("#menu").onclick = () => {
  if (!mobile.matches) document.body.classList.toggle("collapsed");
  drawer(true);
};
$("#shade").onclick = $("#close").onclick = () => {
  drawer(false);
  $("#menu").focus();
};

function show(el, text) {
  el.hidden = !text;
  el.textContent = text || "";
}
function select(id) {
  selected = id;
  history.replaceState(null, "", id ? "#" + id : location.pathname);
  settled = current()?.settled ?? false;
  tabMatchesSelection = true;
  $("#search").value = "";
  previousMessages = "";
  show($("#notice"), "");
  drawer(false);
  restoreDraft();
  render();
  if (!mobile.matches || !id) box.focus();
  acknowledge();
}
$("#new").onclick = () => select(null);
$("#search").oninput = rail;
for (const tab of ["active", "settled"]) {
  $("#" + tab).onclick = () => {
    settled = tab === "settled";
    tabMatchesSelection = false;
    rail();
  };
}
function elapsed(start) {
  const secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
}
function recent(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "Now";
  if (minutes < 60) return minutes + "m";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h";
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
function updateStatus(status, s) {
  status.textContent = s.running
    ? elapsed(s.started)
    : s.unread
      ? "Done"
      : recent(s.updated);
  if (s.running || s.unread) status.className = "attention";
  if (s.running)
    status.setAttribute("aria-label", "Working " + status.textContent);
}
let directory;
let grouped = false;
const context = contextTools({
  onContext(status, linked) {
    liveAccess = status === "live";
    linkedJob = linked;
    showStarters();
  },
  post,
  refresh,
  notify: (message) => show($("#notice"), message),
  insert(content) {
    const message = [box.value, content].filter(Boolean).join("\n\n");
    if (message.length > box.maxLength) return false;
    box.value = message;
    box.oninput();
    return true;
  },
});
$("#group").onclick = () => {
  grouped = !grouped;
  $("#group").setAttribute("aria-pressed", String(grouped));
  rail();
};
function rail() {
  $("#active").setAttribute("aria-pressed", String(!settled));
  $("#settled").setAttribute("aria-pressed", String(settled));
  const query = $("#search").value.toLowerCase().trim();
  const matched = sessions
    .filter((s) => s.settled === settled)
    .map((s) => ({ s, records: context.resolve(s.links) }))
    .filter(({ s, records }) =>
      [s.title, ...records.map((r) => r.name)].some((name) =>
        name.toLowerCase().includes(query),
      ),
    )
    .sort(
      ({ s: a }, { s: b }) =>
        Number(b.pinned) - Number(a.pinned) || b.updated - a.updated,
    );
  const groups = new Map();
  for (const { s, records } of matched) {
    const jobs = grouped ? context.jobs(records) : [];
    for (const job of jobs.length ? jobs : [null]) {
      const id = job?.id;
      if (!groups.has(id))
        groups.set(id, { heading: job?.name || "General", list: [] });
      groups.get(id).list.push({ s, subtitle: context.summary(records) });
    }
  }
  const rows = [...groups.values()].flatMap(({ heading, list }) =>
    list.map((item, i) => ({
      ...item,
      heading: grouped && i === 0 ? heading : "",
    })),
  );
  const nav = $("#sessions");
  const signature = JSON.stringify([
    ready,
    query,
    selected,
    settled,
    rows.map(({ s, heading, subtitle }) => [
      s.id,
      s.title,
      s.pinned,
      s.running,
      s.unread,
      heading,
      subtitle,
    ]),
  ]);
  if (signature === previousRail) {
    nav
      .querySelectorAll(".session")
      .forEach((el, index) => updateStatus(el.lastChild, rows[index].s));
    return;
  }
  previousRail = signature;
  const items = [];
  for (const { s, heading, subtitle } of rows) {
    if (heading) {
      const h = document.createElement("h3");
      h.textContent = heading;
      items.push(h);
    }
    const b = document.createElement("button");
    b.className = "session";
    b.dataset.id = s.id;
    b.title = s.title;
    if (s.id === selected) b.setAttribute("aria-current", "true");
    const title = document.createElement("span");
    title.textContent = s.title;
    if (subtitle) {
      const secondary = document.createElement("span");
      secondary.className = "subtitle";
      secondary.textContent = subtitle;
      title.append(secondary);
      b.title += " · " + subtitle;
    }
    const status = document.createElement("small");
    updateStatus(status, s);
    b.append(icon(s.pinned ? "pin" : "chat"), title, status);
    b.onclick = () => select(s.id);
    items.push(b);
  }
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.textContent = query
      ? "No matching sessions"
      : !ready
        ? "Loading…"
        : settled
          ? "No settled sessions yet"
          : "Your active sessions will appear here.";
    items.push(empty);
  }
  const focused = nav.contains(document.activeElement)
    ? document.activeElement.dataset.id
    : null;
  nav.replaceChildren(...items);
  if (focused)
    items.find((b) => b.dataset.id === focused)?.focus({ preventScroll: true });
}
function controls() {
  const running = current()?.running;
  const send = $("#send");
  $("#contextBar").inert = $("#links").inert = busy || !ready;
  $("#context").disabled = busy || !ready || !directory;
  if (!directory) $("#context").lastChild.textContent = "Loading records…";
  $("#attach").disabled = busy || !ready || pending().length >= 3;
  skill.disabled = busy;
  $("#attachments").inert = busy;
  send.formNoValidate = Boolean(running);
  send.disabled =
    !ready || busy || (!running && !box.value.trim() && !pending().length);
  const name = running ? "Stop" : "Send";
  if (send.getAttribute("aria-label") !== name) {
    send.setAttribute("aria-label", name);
    send.replaceChildren(icon(running ? "stop" : "arrow"));
  }
  send.title = name;
}
function fileButton(id, file) {
  const label = file.name + (file.page ? " · p. " + file.page : "");
  const chip = button("Download original " + label, "download", () =>
    original(id, file),
  );
  chip.className = "original";
  chip.append(label);
  return chip;
}

const wide = matchMedia("(min-width: 1100px)");
const details = $("#details");
const toggle = $("#toggleDetails");
function layoutDetails() {
  const open = wide.matches && toggle.getAttribute("aria-expanded") === "true";
  details.hidden = !open;
  toggle.hidden = !wide.matches;
  // Keep one set of live record controls, including while changing widths.
  const controls = [$("#contextBar"), $("#links")];
  if (open) $("#recordsPane").append(...controls);
  else $("#composer").before(...controls);
}
toggle.onclick = () => {
  toggle.setAttribute("aria-expanded", String(details.hidden));
  layoutDetails();
};
wide.onchange = layoutDetails;
layoutDetails();
const tabs = [$("#contextTab"), $("#filesTab")];
function selectTool(active) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.tabIndex = selected ? 0 : -1;
    tab.setAttribute("aria-selected", String(selected));
    document.getElementById(tab.getAttribute("aria-controls")).hidden =
      !selected;
  }
  active.focus();
}
for (const tab of tabs) {
  tab.onclick = () => selectTool(tab);
  tab.onkeydown = (event) => {
    const other = tabs[1 - tabs.indexOf(tab)];
    const next = {
      Home: tabs[0],
      End: tabs[1],
      ArrowLeft: other,
      ArrowRight: other,
    }[event.key];
    if (!next) return;
    event.preventDefault();
    selectTool(next);
  };
}
let previousFiles;
function render() {
  const s = current();
  context.sync(directory, s);
  const files = s?.messages.flatMap((message) => message.files ?? []) ?? [];
  const fileKey = JSON.stringify([s?.id, files]);
  if (fileKey !== previousFiles) {
    previousFiles = fileKey;
    $("#filesPane p").hidden = files.length > 0;
    $("#originals").replaceChildren(
      ...files.map((file) => fileButton(s.id, file)),
    );
  }
  if (tabMatchesSelection && s) settled = s.settled;
  rail();
  controls();
  $("#title").textContent = s?.title ?? "New session";
  document.title = $("#title").textContent + " · BuildTrack Agent";
  $("#actions").hidden = !s;
  $("#private").hidden = !!s;
  $("#workspace").classList.toggle("empty", !s);
  $("#reviewWorkflow").hidden = !s?.proposal;
  $("#intro").hidden = $("#ideas").hidden = !!s;
  const scroll = $("#scroll");
  scroll.hidden = !s;
  if (!s) return;
  const pin = $("#pin");
  pin.title = s.pinned ? "Unpin" : "Pin";
  pin.setAttribute("aria-label", pin.title);
  pin.setAttribute("aria-pressed", String(s.pinned));
  const action = s.settled ? "Reopen" : "Settle";
  if ($("#settle").textContent !== action)
    $("#settle").replaceChildren(icon(s.settled ? "reopen" : "check"), action);
  const bottom =
    !previousMessages ||
    scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 70;
  const signature = JSON.stringify([s.messages, s.running]);
  if (signature !== previousMessages) {
    previousMessages = signature;
    const log = $("#messages");
    for (const [i, m] of s.messages.entries()) {
      let row = log.children[i];
      if (!row) {
        row = document.createElement("article");
        log.append(row);
      }
      renderMessage(row, m, s.id, !s.running || i < s.messages.length - 1);
    }
    while (log.children.length > s.messages.length) log.lastChild.remove();
  }
  show($("#progress"), s.running ? "Working · " + elapsed(s.started) : "");
  show($("#problem"), s.error);
  if (bottom) scroll.scrollTop = scroll.scrollHeight;
}

async function post(path, body) {
  if (leaving) throw new Error("Signed out.");
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
    body: JSON.stringify(body),
  });
  checkSession(response);
  if (response.ok && path === "file") return response.blob();
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error || "Unable to make that change.");
  return data;
}
let lastDirectory = 0;
let loadingDirectory = false;
let directoryRevision = 0;
async function loadDirectory() {
  if (loadingDirectory || leaving) return;
  loadingDirectory = true;
  const revision = directoryRevision;
  try {
    const response = await fetch("/api", {
      cache: "no-store",
      signal: AbortSignal.timeout(50000),
    });
    checkSession(response);
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (
      data.workspaceId !== workspaceId ||
      response.headers.get("X-Employee") !== employee
    ) {
      leave("/");
      return;
    }
    if (revision !== directoryRevision) return;
    directory = data.directory;
    const links = new Map(data.sessions.map((s) => [s.id, s.links]));
    for (const s of sessions) s.links = links.get(s.id) ?? [];
  } catch {
    directory = { status: "unavailable", records: [] };
    for (const s of sessions) s.links = [];
  } finally {
    loadingDirectory = false;
    if (!leaving && revision !== directoryRevision) void loadDirectory();
    else if (!leaving) {
      lastDirectory = Date.now();
      render();
    }
  }
}
async function refresh(poll = false) {
  if (leaving) return;
  clearTimeout(timer);
  const version = ++request;
  try {
    // Streaming updates carry no BuildTrack data. Refresh records separately
    // on focus, explicit edits, and at most 30 seconds apart during live use.
    const activity =
      poll &&
      (directory?.status === "live" ||
        (!employee && directory?.status === "unavailable")) &&
      Date.now() - lastDirectory < 30000;
    const r = await fetch(activity ? "/api/activity" : "/api", {
      cache: "no-store",
      headers: { "X-Defer-Directory": "1" },
      signal: AbortSignal.timeout(8000),
    });
    checkSession(r);
    if (!r.ok) throw new Error();
    const data = await r.json();
    if (version !== request) return;
    const user = r.headers.get("X-Employee");
    if (!workspaceId) {
      employee = user;
      $("#codexLink").hidden = r.headers.get("X-Codex") !== "personal";
      if (employee) {
        if (r.headers.get("X-Codex") === "personal") void checkAdmin();
        $("#identity").textContent = employee;
        $("#identity").title = employee;
        $("#provider").hidden = true;
        $("#identity").hidden = $("#logout").hidden = false;
      }
      workspaceId = data.workspaceId;
      if (employee) {
        try {
          // A background tab can miss the account-change signal.
          if (sessionStorage.getItem("cdb.workspace") !== workspaceId) {
            sessionStorage.clear();
            sessionStorage.setItem("cdb.workspace", workspaceId);
          }
        } catch {
          /* Only use the in-memory draft if storage is unavailable. */
        }
      }
      restoreDraft();
      box.disabled = false;
    } else if (workspaceId !== data.workspaceId || user !== employee) {
      leave("/");
      return;
    }
    catalog(data);
    if (!data.directory) {
      if (!activity) {
        if (!poll) directoryRevision++;
        void loadDirectory();
      }
      const previous = new Map(sessions.map((s) => [s.id, s.links]));
      for (const s of data.sessions) s.links = previous.get(s.id) ?? [];
    } else {
      directory = data.directory;
      lastDirectory = Date.now();
    }
    sessions = data.sessions;
    ready = true;
    $("#connection").hidden = true;
    $("#provider").textContent = "Connected locally";
    $("#model").textContent = data.label;
    $("#model").title = data.label;
    if (selected && !current()) select(null);
    else render();
    acknowledge();
  } catch {
    if (version !== request) return;
    ready = false;
    $("#connection").hidden = false;
    $("#provider").textContent = "Disconnected";
    controls();
  } finally {
    if (version === request)
      timer = setTimeout(
        () => refresh(true),
        sessions.some((s) => s.running) ? 450 : 2500,
      );
  }
}
let reading = false;
async function acknowledge() {
  const s = current();
  if (!s?.unread || s.running || document.hidden || reading || !ready) return;
  reading = true;
  try {
    await post("update", { id: s.id, unread: false });
    s.unread = false;
    rail();
  } catch {
    /* Retry on the next snapshot. */
  } finally {
    reading = false;
  }
}
document.onvisibilitychange = () => {
  if (!document.hidden) refresh();
};
async function mutate(path, body, success) {
  if (busy) return;
  busy = true;
  for (const button of document.querySelectorAll("#actions button"))
    button.disabled = true;
  controls();
  show($("#notice"), "");
  try {
    if (body.files) body.files = await Promise.all(body.files.map(encodeFile));
    const result = await post(path, body);
    if (leaving) return;
    success?.(result);
    await refresh();
  } catch (err) {
    show($("#notice"), err.message);
  } finally {
    busy = false;
    controls();
    for (const button of document.querySelectorAll("#actions button"))
      button.disabled = false;
  }
}
$("#pin").onclick = () =>
  mutate("update", { id: selected, pinned: !current().pinned });
$("#settle").onclick = () => {
  tabMatchesSelection = true;
  mutate("update", { id: selected, settled: !current().settled });
};
$("#rename").onclick = () => {
  $("#name").value = current().title;
  dialog.showModal();
  $("#name").select();
};
$("#cancel").onclick = () => dialog.close();
$("#renameForm").onsubmit = (e) => {
  e.preventDefault();
  const title = $("#name").value.trim();
  if (!title || busy) return;
  dialog.close();
  mutate("update", { id: selected, title });
};
box.oninput = () => {
  if (!selected && !box.value.trim()) starterId = undefined;
  writeDraft(key(), box.value);
  sizeBox();
  controls();
};
box.onkeydown = (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || mobile.matches)
    return;
  e.preventDefault();
  if (!current()?.running) $("#composer").requestSubmit();
};
$("#composer").onsubmit = (e) => {
  e.preventDefault();
  if (busy || !ready) return;
  const id = selected;
  if (current()?.running) return mutate("stop", { id });
  const text = box.value;
  const files = pending();
  if (!text.trim() && !files.length) return;
  const message =
    text.trim() ||
    "Review the attached material. Summarize what you can verify and flag any uncertainties.";
  const submitted = key();
  drafts.set(submitted, text);
  mutate(
    "send",
    {
      id,
      text: message,
      files,
      skill: skill.value || undefined,
      workflow: id ? undefined : starterId,
      revision: !id && starterId ? starterRevision : undefined,
      submission: !id && starterId ? submission : undefined,
      ...(!id && context.links().length ? { links: context.links() } : {}),
    },
    (result) => {
      if (!id) {
        starterId = undefined;
        context.clear();
      }
      attachments.delete(id);
      choices.delete(id);
      if (drafts.get(submitted) === text) writeDraft(submitted, "");
      if (selected === id) {
        if (!id) {
          const next = box.value === text ? "" : box.value;
          writeDraft(submitted, "");
          selected = result.id;
          writeDraft(key(), next);
          history.replaceState(null, "", "#" + selected);
          tabMatchesSelection = true;
          previousMessages = "";
        }
        restoreDraft();
        if (!mobile.matches) box.focus();
      }
    },
  );
};
document.onkeydown = (e) => {
  if (document.querySelector("dialog[open], #apps:popover-open")) return;
  if (e.key === "Escape" && document.body.classList.contains("drawer"))
    $("#close").click();
  if (
    e.key === "/" &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.target.matches("input,textarea,select")
  ) {
    e.preventDefault();
    document.body.classList.remove("collapsed");
    drawer(true);
    $("#search").focus();
  }
};
box.disabled = true;
function hasLocalDraft() {
  try {
    const id = sessionStorage.getItem("cdb.workspace");
    return (
      id &&
      Object.keys(sessionStorage).some(
        (key) =>
          key.startsWith("cdb.draft." + id + ".") &&
          sessionStorage.getItem(key)?.trim(),
      )
    );
  } catch {
    return false;
  }
}
if (location.origin === "https://ai.example.test" && !hasLocalDraft()) {
  const session = /^#[a-zA-Z0-9_-]{1,256}$/.test(location.hash)
    ? location.hash
    : "";
  location.replace("https://app.example.test/agent" + session);
} else {
  refresh();
}

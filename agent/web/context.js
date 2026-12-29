const $ = (selector) => document.querySelector(selector);
const picker = $("#picker");
const review = $("#reviewDialog");
const search = $("#recordSearch");
const job = $("#reviewJob");
const text = $("#briefText");
const kinds = ["job", "vendor", "customer"];
function element(tag, label) {
  const el = document.createElement(tag);
  el.textContent = label;
  return el;
}
function error(id, message) {
  const el = $(id);
  el.hidden = !message;
  el.textContent = message || "";
}
function chip(record, remove) {
  const b = element("button", record.name);
  b.setAttribute("aria-label", "Remove " + record.name);
  b.title = "Remove " + record.name;
  b.onclick = remove;
  return b;
}
export function contextTools({ post, refresh, insert, notify, onContext }) {
  let directory = new Map();
  let status = "unavailable";
  let sessionId = null;
  let saved = [];
  let draft = [];
  let editing = new Set();
  let category = "job";
  let previous = "";
  let saving = false;
  let generation = 0;

  function resolve(ids = []) {
    return ids.map((id) => directory.get(id)).filter(Boolean);
  }
  function jobs(records) {
    return records.filter((r) => r.kind === "job");
  }
  function active() {
    return resolve(sessionId ? saved : draft);
  }
  function paint() {
    const list = active();
    const linked = jobs(list).length > 0;
    onContext?.(status, linked);
    $("#links").replaceChildren(
      ...list.map((r) =>
        chip(r, () =>
          save(list.filter((item) => item.id !== r.id).map((item) => item.id)),
        ),
      ),
    );
    $("#brief").hidden = $("#decision").hidden = !linked;
    $("#context").lastChild.textContent = list.length
      ? "Link records"
      : "Add context";
    $("#context").title = list.length
      ? "Codex can look up linked jobs with your BuildTrack permissions."
      : "Choose jobs, vendors or customers";
  }
  function sync(source, session) {
    const id = session?.id ?? null;
    const signature = JSON.stringify([source, id, session?.links]);
    if (signature === previous) return;
    previous = signature;
    status = source?.status || "unavailable";
    directory = new Map((source?.records ?? []).map((r) => [r.id, r]));
    sessionId = id;
    saved = session?.links ?? [];
    draft = resolve(draft).map((r) => r.id);
    if (picker.open || review.open) {
      picker.close();
      review.close();
      if (!saving)
        notify(
          "The available records changed. Open context again to review them.",
        );
    }
    $("#selection").replaceChildren();
    $("#records").replaceChildren();
    job.replaceChildren();
    paint();
  }
  function summary(records) {
    const first = jobs(records)[0];
    const parties = records.filter((r) => r.kind !== "job");
    const party =
      parties.find(
        (p) => first?.related?.includes(p.id) || p.related?.includes(first?.id),
      ) || parties[0];
    const shown = [first, party].filter(Boolean);
    const extra = records.length - shown.length;
    return shown.map((r) => r.name).join(" · ") + (extra ? " +" + extra : "");
  }
  async function save(ids) {
    if (saving || status === "unavailable") return;
    saving = true;
    const id = sessionId;
    $("#saveLinks").disabled = true;
    $("#records").inert = $("#selection").inert = true;
    try {
      if (id) {
        await post("update", { id, links: ids });
        await refresh();
      } else {
        draft = ids;
        paint();
      }
      picker.close();
    } catch (e) {
      if (picker.open) error("#pickerError", e.message);
      else notify(e.message);
    } finally {
      saving = false;
      $("#records").inert = $("#selection").inert = false;
      $("#saveLinks").disabled = status === "unavailable";
    }
  }
  function choose(r) {
    if (editing.has(r.id)) editing.delete(r.id);
    else if (editing.size < 20) editing.add(r.id);
    else return error("#pickerError", "Choose up to 20 records.");
    error("#pickerError", "");
    browse();
  }
  function browse() {
    $("#selection").replaceChildren(
      ...resolve([...editing]).map((r) => chip(r, () => choose(r))),
    );
    const query = search.value.toLowerCase().trim();
    for (const kind of kinds)
      $("#" + kind + "s").setAttribute(
        "aria-pressed",
        String(!query && kind === category),
      );
    const list = [...directory.values()].filter((r) =>
      query ? r.name.toLowerCase().includes(query) : r.kind === category,
    );
    const records = $("#records");
    const focused = document.activeElement.dataset.record;
    const rows = list.map((r) => {
      const b = element("button", r.name);
      b.dataset.record = r.id;
      b.setAttribute("aria-pressed", String(editing.has(r.id)));
      b.append(element("small", r.kind));
      b.onclick = () => choose(r);
      return b;
    });
    records.replaceChildren(...rows);
    if (!rows.length)
      records.append(
        element(
          "p",
          status === "unavailable"
            ? "The directory is unavailable. Existing links are unchanged."
            : "No matching records.",
        ),
      );
    if (focused)
      rows
        .find((r) => r.dataset.record === focused)
        ?.focus({ preventScroll: true });
  }
  $("#context").onclick = () => {
    editing = new Set(active().map((r) => r.id));
    category = "job";
    search.value = "";
    $("#directoryStatus").textContent =
      (status === "demo" ? "Sample records" : "BuildTrack") +
      " · Codex can read linked jobs. Mention a job by name to link it.";
    $("#saveLinks").disabled = status === "unavailable" || saving;
    error("#pickerError", "");
    browse();
    picker.showModal();
    if (!matchMedia("(max-width:740px)").matches) search.focus();
  };
  $("#cancelLinks").onclick = () => picker.close();
  $("#saveLinks").onclick = () => save([...editing]);
  search.oninput = browse;
  for (const kind of kinds)
    $("#" + kind + "s").onclick = () => {
      category = kind;
      search.value = "";
      browse();
    };

  function preview(show) {
    $("#fields").hidden = $("#reviewDecision").hidden = show;
    $("#preview").hidden = $("#insertBrief").hidden = !show;
  }
  async function loadBrief() {
    const ticket = ++generation;
    text.value = "";
    text.placeholder = "Loading the latest job brief…";
    text.disabled = $("#insertBrief").disabled = true;
    error("#reviewError", "");
    try {
      const response = await post("brief", { id: job.value });
      if (ticket !== generation) return;
      text.value = response.text;
      text.disabled = $("#insertBrief").disabled = false;
    } catch (e) {
      if (ticket === generation) {
        text.placeholder = "";
        error("#reviewError", e.message);
      }
    }
  }
  function openReview(decision) {
    generation++;
    text.disabled = $("#insertBrief").disabled = false;
    const available = jobs(active());
    if (!available.length) return;
    job.replaceChildren(...available.map((r) => new Option(r.name, r.id)));
    job.disabled = available.length === 1;
    $("#reviewHeading").textContent = decision
      ? "Private decision draft"
      : "Review job brief";
    $("#reviewHint").textContent =
      (status === "demo" ? "Sample records · " : "") +
      (decision
        ? "This stays private. Nothing is written to BuildTrack."
        : "Only the edited text will be added to your message.");
    $("#fields").reset();
    const today = new Date();
    $("#when").valueAsNumber = Date.UTC(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    );
    error("#reviewError", "");
    preview(!decision);
    review.showModal();
    job.onchange = decision ? null : loadBrief;
    if (!decision) loadBrief();
  }
  $("#brief").onclick = () => openReview(false);
  $("#decision").onclick = () => openReview(true);
  $("#fields").onsubmit = (e) => {
    e.preventDefault();
    const blank = [...$("#fields").elements].find(
      (input) => input.required && !input.value.trim(),
    );
    if (blank) {
      error("#reviewError", "Complete all the fields to review your draft.");
      blank.focus();
      return;
    }
    error("#reviewError", "");
    text.value = [
      "Private decision draft · " + job.selectedOptions[0].text,
      "Decision: " + $("#statement").value.trim(),
      "Decided by: " + $("#actor").value.trim(),
      "Date: " + $("#when").value,
      "Source: " + $("#source").value.trim(),
      "Evidence: " + $("#evidence").value.trim(),
    ].join("\n");
    job.disabled = true;
    preview(true);
    text.focus();
  };
  $("#closeReview").onclick = () => review.close();
  review.onclose = () => {
    if (review.open) return;
    generation++;
    text.value = "";
    $("#fields").reset();
  };
  $("#insertBrief").onclick = () => {
    const content = text.value.trim();
    if (!content) return error("#reviewError", "Enter text to insert.");
    if (!insert(content))
      return error("#reviewError", "Shorten the text to fit the message.");
    review.close();
    $("#message").focus();
  };
  return {
    sync,
    resolve,
    jobs,
    summary,
    links: () => draft,
    clear: () => {
      draft = [];
      paint();
    },
  };
}

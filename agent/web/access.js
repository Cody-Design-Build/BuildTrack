const $ = (id) => document.querySelector(id);
let timer;
let connecting = false;
async function update(start = false) {
  clearTimeout(timer);
  $("#connect").disabled = true;
  try {
    const r = await fetch(
      "/auth/codex",
      start
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          }
        : { cache: "no-store" },
    );
    if (r.status === 401) {
      location.replace("/login");
      return;
    }
    if (!r.ok) throw Error();
    const data = await r.json();
    if (data.connected && connecting) {
      location.replace("/");
      return;
    }
    $("h1").textContent = data.connected
      ? "Your Codex connection"
      : "Connect your Codex account";
    $("#hint").textContent =
      "Signed in as " +
      data.username +
      ". Use your own ChatGPT account. Only enter a code you requested here.";
    $("#exit").hidden = false;
    $("#back").hidden = !data.connected;
    $("#connect").textContent = data.connected
      ? "Reconnect Codex"
      : "Connect my Codex account";
    $("#connect").hidden = !!data.pending;
    $("#code").hidden = $("#verify").hidden = !data.code;
    $("#code").textContent = data.code ?? "";
    $("#status").textContent = data.error
      ? "Couldn’t connect. Check that device code login is enabled in ChatGPT security settings and try again."
      : data.pending
        ? data.code
          ? "Enter this code at OpenAI, then return here."
          : "Requesting a code…"
        : data.connected
          ? "Connected."
          : "Your conversations remain private to this workspace.";
    if (data.pending) {
      connecting = true;
      timer = setTimeout(() => update(), 2500);
    }
  } catch {
    $("#status").textContent =
      "Connection interrupted. Reload to check your account.";
  } finally {
    $("#connect").disabled = false;
  }
}
if (location.origin === "https://ai.example.test") {
  const session = /^#[a-zA-Z0-9_-]{1,256}$/.test(location.hash)
    ? location.hash
    : "";
  location.replace("https://app.example.test/agent" + session);
} else if (location.pathname === "/codex") {
  $("#login").hidden = true;
  $("#connect").onclick = () => {
    connecting = true;
    void update(true);
  };
  $("#exit").onclick = async () => {
    const res = await fetch("/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (res.ok) {
      sessionStorage.clear();
      location.replace("/login");
    }
  };
  void update();
}
window.addEventListener("pagehide", () => {
  clearTimeout(timer);
  $("#code").textContent = "";
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});

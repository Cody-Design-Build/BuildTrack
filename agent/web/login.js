const form = document.querySelector("#loginForm");
const submit = document.querySelector("#login");
const user = document.querySelector("#username");
const password = document.querySelector("#password");
const error = document.querySelector("#loginError");

window.addEventListener("pagehide", () => {
  form.reset();
  password.value = "";
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

form.onsubmit = async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = "Signing in…";
  error.hidden = true;
  try {
    const response = await fetch("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: user.value.trim(),
        password: password.value,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok) {
      try {
        sessionStorage.clear();
      } catch {
        /* Storage may be blocked. */
      }
      if ("BroadcastChannel" in window) {
        const channel = new BroadcastChannel("cdb.auth");
        channel.postMessage("changed");
        channel.close();
      }
      location.replace("/");
      return;
    }
    error.textContent =
      (await response.json()).error ||
      "Sign-in failed. Check your username and password.";
  } catch {
    error.textContent = "Could not connect. Try signing in again.";
  }
  password.value = "";
  submit.disabled = false;
  submit.textContent = "Sign in";
  error.hidden = false;
  password.focus();
};

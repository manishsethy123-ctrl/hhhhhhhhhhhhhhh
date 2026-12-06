/* CHATLY – app entry: screens, navigation, theme and module wiring */
import { isConfigured } from "./firebase-config.js";
import { $, $$, state, toast, closeModal, confirmDialog, avatar } from "./utils.js";
import { initAuth, logout, resetAuthUI } from "./auth/authentication.js";
import { initProfile, loadMyProfile, fillProfileForms, startPresence, stopPresence, openProfileModal } from "./profile/profile.js";
import { initFollow, startFollow, stopFollow, getCounts, onFollowUpdate, showRequestsTab } from "./follow/follow.js";
import { initChat, startChat, stopChat, openChat, closeChat } from "./chat/chat.js";

/* ------------------------------- screens --------------------------------- */
function showScreen(name) {
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === `screen-${name}`));
}

/* ------------------------------ navigation ------------------------------- */
function setView(name) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  $$("[data-nav]").forEach((b) => b.classList.toggle("active", b.dataset.nav === name));
  if (name === "search" && matchMedia("(hover:hover)").matches) setTimeout(() => $("#search-input").focus(), 50);
}
function setBadge(which, n) {
  $$(`[data-badge="${which}"]`).forEach((b) => {
    b.textContent = n > 99 ? "99+" : n;
    b.hidden = n === 0;
  });
}

/* --------------------------------- theme --------------------------------- */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("chatly-theme", t);
  $("#dark-switch").checked = t === "dark";
  document.querySelector('meta[name="theme-color"]').content = t === "dark" ? "#0f1224" : "#f2f4fa";
}
const toggleTheme = () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

/* ------------------------------ notifications ---------------------------- */
function refreshNotifButton() {
  const b = $("#notif-btn");
  if (!("Notification" in window)) { b.textContent = "Not supported"; b.disabled = true; return; }
  const p = Notification.permission;
  b.textContent = p === "granted" ? "Enabled" : p === "denied" ? "Blocked in browser" : "Enable";
  b.disabled = p !== "default";
}

/* ----------------------------- session flow ------------------------------ */
function refreshProfileUi() {
  const p = state.profile;
  $("#rail-profile").innerHTML = avatar(p, "sm");
  $("#settings-name").textContent = `@${p.username}`;
  $("#settings-phone").textContent = state.user.phoneNumber || "";
  $("#settings-avatar").innerHTML = avatar(p, "lg");
  fillProfileForms();
}

function enterApp() {
  refreshProfileUi();
  startPresence(state.user.uid);
  startFollow(state.user.uid);
  startChat(state.user.uid);
  setView("chats");
  showScreen("app");
}

async function onSignedIn(user) {
  state.user = user;
  showScreen("loading");
  try {
    const profile = await loadMyProfile(user);
    if (!profile) { fillProfileForms(); showScreen("setup"); return; }  // first-time user → create profile
    enterApp();
  } catch (err) {
    console.error("Could not load account", err);
    $("#error-text").textContent = err?.code === "permission-denied"
      ? "Firestore rejected the request. Publish the security rules from the README and try again."
      : (err?.message || "Unknown error.");
    showScreen("error");
  }
}

function onSignedOut() {
  stopFollow();
  stopChat();
  stopPresence(false);
  state.user = null;
  state.profile = null;
  resetAuthUI();
  $$(".modal.open").forEach((m) => m.classList.remove("open"));
  showScreen("auth");
}

async function doLogout() {
  if (!(await confirmDialog({ title: "Log out of CHATLY?", message: "You'll need to verify your phone number again to sign back in.", confirmText: "Log out" }))) return;
  try {
    await stopPresence(true); // mark offline while still authenticated
    await logout();
  } catch (err) {
    console.error(err);
    toast("Couldn't log out. Please try again.", "error");
  }
}

/* ---------------------------------- boot --------------------------------- */
applyTheme(localStorage.getItem("chatly-theme") === "dark" ? "dark" : "light");
if (!isConfigured) $("#config-banner").hidden = false;

const goToChat = (uid) => { closeModal("profile-modal"); setView("chats"); openChat(uid); };

initProfile({
  onSetupDone: enterApp,
  onProfileUpdated: refreshProfileUi,
  onEditOwn: () => { setView("settings"); closeChat(); },
});
initFollow({
  onMessage: goToChat,
  onViewProfile: openProfileModal,
  onBadge: (n) => setBadge("requests", n),
  onOpenRequests: () => { showRequestsTab(); setView("requests"); closeChat(); },
});
initChat({ onViewProfile: openProfileModal, onUnread: (n) => setBadge("chats", n) });
onFollowUpdate(() => {
  const c = getCounts();
  $("#stat-followers").textContent = c.followers;
  $("#stat-following").textContent = c.following;
});

// navigation & chrome
$$("[data-nav]").forEach((b) => b.addEventListener("click", () => { setView(b.dataset.nav); closeChat(); }));
$("#rail-profile").addEventListener("click", () => state.user && openProfileModal(state.user.uid));
$("#settings-avatar-btn").addEventListener("click", () => openProfileModal(state.user.uid));
$("#theme-toggle").addEventListener("click", toggleTheme);
$("#dark-switch").addEventListener("change", (e) => applyTheme(e.target.checked ? "dark" : "light"));
$("#logout-btn").addEventListener("click", doLogout);
$("#settings-logout").addEventListener("click", doLogout);
$("#error-retry").addEventListener("click", () => location.reload());
$("#error-logout").addEventListener("click", () => logout());
$("#notif-btn").addEventListener("click", async () => {
  const r = await Notification.requestPermission();
  refreshNotifButton();
  toast(r === "granted" ? "Desktop notifications enabled" : "Notifications weren't enabled", r === "granted" ? "success" : "info");
});
refreshNotifButton();

// modals: close on backdrop / ✕ / Escape
$$(".modal").forEach((m) => m.addEventListener("click", (e) => {
  if (e.target === m || e.target.closest("[data-close-modal]")) { if (m.id !== "confirm-modal") m.classList.remove("open"); }
}));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  $("#lightbox").classList.remove("open");
  $$(".modal.open:not(#confirm-modal)").forEach((m) => m.classList.remove("open"));
  $("#emoji-panel").hidden = true;
});

window.addEventListener("online", () => toast("Back online", "success", 2000));
window.addEventListener("offline", () => toast("You're offline. Messages will send when you reconnect.", "info", 4000));

initAuth({ onSignedIn, onSignedOut });

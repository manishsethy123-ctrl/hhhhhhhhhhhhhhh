/* Shared helpers: DOM shortcuts, formatting, toasts, modals, user cache */
import { db } from "./firebase-config.js";
import { doc, getDoc } from "firebase/firestore";

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Global app state shared between modules */
export const state = { user: null, profile: null };
/** uid -> user document (kept fresh by snapshot listeners where possible) */
export const userCache = new Map();

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
export const icon = (name, cls = "") =>
  `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
export const spinner = () => `<div class="spinner-block"><span class="spinner"></span></div>`;

export const chatIdFor = (a, b) => [a, b].sort().join("_");

export function debounce(fn, wait = 300) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

/* ---------- time ---------- */
export function toDate(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === "function") return ts.toDate();
  if (ts instanceof Date) return ts;
  const d = new Date(ts);
  return isNaN(d) ? null : d;
}
export const ms = (ts) => toDate(ts)?.getTime() ?? 0;
export const timeShort = (ts) => {
  const d = toDate(ts);
  return d ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
};
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export function dayLabel(ts) {
  const d = toDate(ts) || new Date();
  const diff = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short", year: diff > 300 ? "numeric" : undefined });
}
export function listTime(ts) {
  const d = toDate(ts);
  if (!d) return "";
  const diff = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);
  if (diff === 0) return timeShort(d);
  if (diff === 1) return "Yesterday";
  if (diff < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}
/** A user is "online" if the flag is set AND the heartbeat is recent (handles closed tabs / crashes) */
export function isOnline(u) {
  if (!u?.online) return false;
  const t = ms(u.lastSeen);
  return !!t && Date.now() - t < 150000;
}
export function statusText(u) {
  if (!u) return "";
  if (isOnline(u)) return "Online";
  const d = toDate(u.lastSeen);
  if (!d) return "Offline";
  const diff = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);
  if (diff === 0) return `Last seen today at ${timeShort(d)}`;
  if (diff === 1) return `Last seen yesterday at ${timeShort(d)}`;
  return `Last seen ${d.toLocaleDateString([], { day: "numeric", month: "short" })}`;
}

/* ---------- avatars ---------- */
export function avatar(user, size = "md") {
  const name = user?.username || "?";
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  const inner = user?.profilePicture
    ? `<img src="${esc(user.profilePicture)}" alt="" loading="lazy">`
    : esc(name.charAt(0).toUpperCase());
  return `<span class="avatar avatar-${size}" style="--h:${h}">${inner}</span>`;
}
export const avatarWithStatus = (user, size = "md") =>
  `<span class="avatar-wrap">${avatar(user, size)}${isOnline(user) ? '<i class="online-dot"></i>' : ""}</span>`;

/* ---------- user fetching ---------- */
export async function fetchUser(uid, force = false) {
  if (!force && userCache.has(uid)) return userCache.get(uid);
  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (!snap.exists()) return null;
    const u = { id: uid, ...snap.data() };
    userCache.set(uid, u);
    return u;
  } catch (err) {
    console.error("fetchUser failed", err);
    return null;
  }
}

/* ---------- UI helpers ---------- */
export function setLoading(btn, on) {
  if (!btn) return;
  btn.classList.toggle("loading", on);
  btn.disabled = on;
}
export function toast(message, type = "info", duration = 3800, onClick) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  const sym = { success: "check", error: "x", message: "chat", info: "bell" }[type] || "bell";
  el.innerHTML = `${icon(sym)}<span>${esc(message)}</span>`;
  if (onClick) {
    el.classList.add("clickable");
    el.addEventListener("click", () => { onClick(); el.remove(); });
  }
  box.appendChild(el);
  const remove = () => { el.classList.add("out"); setTimeout(() => el.remove(), 250); };
  setTimeout(remove, duration);
}
export const openModal = (id) => $("#" + id).classList.add("open");
export const closeModal = (id) => $("#" + id).classList.remove("open");

export function confirmDialog({ title, message, confirmText = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    const m = $("#confirm-modal");
    $("#confirm-title").textContent = title;
    $("#confirm-text").textContent = message;
    const ok = $("#confirm-ok");
    const cancel = $("#confirm-cancel");
    ok.textContent = confirmText;
    ok.className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
    const done = (v) => {
      m.classList.remove("open");
      ok.onclick = cancel.onclick = null;
      resolve(v);
    };
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    m.classList.add("open");
    ok.focus();
  });
}

export function friendlyError(err) {
  const code = err?.code || "";
  const map = {
    "permission-denied": "Permission denied by security rules. Make sure the rules from README.md are published.",
    unavailable: "You appear to be offline. Check your connection and try again.",
    "failed-precondition": "A required Firestore index is missing. Open the browser console for the link to create it.",
    "storage/unauthorized": "Storage rules blocked this upload. Check that storage.rules is published.",
    "storage/quota-exceeded": "Storage quota exceeded.",
    "storage/canceled": "Upload cancelled.",
  };
  return map[code] || err?.message || "Something went wrong. Please try again.";
}

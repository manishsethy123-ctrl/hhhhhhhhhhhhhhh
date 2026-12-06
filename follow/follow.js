/* Follow-request system, followers/following lists and user search */
import { db, auth } from "../firebase-config.js";
import {
  collection, query, where, orderBy, limit, onSnapshot, getDocs,
  doc, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp,
} from "firebase/firestore";
import {
  $, $$, esc, icon, avatar, toast, confirmDialog, fetchUser, userCache, debounce, setLoading, spinner, ms, friendlyError,
} from "../utils.js";

let cb = { onMessage() {}, onViewProfile() {}, onBadge() {}, onOpenRequests() {} };
const incoming = new Map(); // senderId   -> request
const outgoing = new Map(); // receiverId -> request
const following = new Set(); // people I follow (accepted)
const followers = new Set(); // people who follow me (accepted)
const listeners = new Set();
let unsubs = [];
let tab = "requests";
let searchResults = [];
let searchTerm = "";
let renderToken = 0;

/* ------------------------------ state access ------------------------------ */
export const isConnected = (uid) => following.has(uid) || followers.has(uid);
export const getConnectedUids = () => [...new Set([...following, ...followers])];
export const getCounts = () => ({ followers: followers.size, following: following.size });
export const onFollowUpdate = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const pendingIncoming = () => [...incoming.values()].filter((r) => r.status === "pending");

export function getRelationship(uid) {
  const f1 = following.has(uid), f2 = followers.has(uid);
  const out = outgoing.get(uid), inc = incoming.get(uid);
  if (f1 && f2) return "mutual";
  if (f1) return "following";
  if (inc?.status === "pending") return "incoming";
  if (f2) return out?.status === "pending" ? "follower_requested" : "follower";
  if (out?.status === "pending") return "requested";
  if (out?.status === "rejected") return "declined";
  return "none";
}

const actBtn = (act, uid, label, cls = "btn-primary") =>
  `<button class="btn btn-sm ${cls}" data-act="${act}" data-uid="${uid}">${label}</button>`;

export function relationshipButtons(uid) {
  const msg = actBtn("message", uid, `${icon("chat")} Message`);
  switch (getRelationship(uid)) {
    case "none": return actBtn("follow", uid, `${icon("user-plus")} Follow`);
    case "declined": return actBtn("follow", uid, "Follow again");
    case "requested": return actBtn("cancel", uid, "Requested", "btn-ghost");
    case "incoming": return actBtn("accept", uid, "Accept") + actBtn("reject", uid, "Decline", "btn-ghost");
    case "following": case "mutual": return msg + actBtn("unfollow", uid, "Unfollow", "btn-ghost");
    case "follower": return msg + actBtn("follow", uid, "Follow back", "btn-ghost");
    case "follower_requested": return msg + actBtn("cancel", uid, "Requested", "btn-ghost");
    default: return "";
  }
}

/* --------------------------------- actions -------------------------------- */
const me = () => auth.currentUser.uid;

async function sendRequest(to) {
  if (to === me()) return;
  const id = `${me()}_${to}`;
  const existing = outgoing.get(to);
  if (existing?.status === "pending" || following.has(to)) return;
  if (existing) await deleteDoc(doc(db, "followRequests", id)); // clear an old declined request first
  await setDoc(doc(db, "followRequests", id), {
    senderId: me(), receiverId: to, status: "pending", createdAt: serverTimestamp(),
  });
}
const cancelRequest = (to) => deleteDoc(doc(db, "followRequests", `${me()}_${to}`));

async function acceptRequest(from) {
  const id = `${from}_${me()}`;
  const batch = writeBatch(db); // atomic: request → accepted AND connection created
  batch.update(doc(db, "followRequests", id), { status: "accepted" });
  batch.set(doc(db, "connections", id), { user1: from, user2: me(), createdAt: serverTimestamp() });
  await batch.commit();
}
const rejectRequest = (from) => updateDoc(doc(db, "followRequests", `${from}_${me()}`), { status: "rejected" });

async function removeConnection(follower, followed) {
  const id = `${follower}_${followed}`;
  const batch = writeBatch(db);
  batch.delete(doc(db, "connections", id));
  batch.delete(doc(db, "followRequests", id));
  await batch.commit();
}

/** Runs the action behind any [data-act] button in the UI */
export async function performAction(act, uid, btn) {
  try {
    if (act === "view") return cb.onViewProfile(uid);
    if (act === "message") return cb.onMessage(uid);
    setLoading(btn, true);
    const name = (await fetchUser(uid))?.username || "this user";
    switch (act) {
      case "follow": await sendRequest(uid); toast(`Follow request sent to @${name}`, "success"); break;
      case "cancel": await cancelRequest(uid); toast("Request cancelled", "info"); break;
      case "accept": await acceptRequest(uid); toast(`You and @${name} are now connected`, "success"); break;
      case "reject": await rejectRequest(uid); toast("Request declined", "info"); break;
      case "unfollow":
        setLoading(btn, false);
        if (!(await confirmDialog({ title: `Unfollow @${name}?`, message: "You will no longer be able to message each other.", confirmText: "Unfollow", danger: true }))) return;
        await removeConnection(me(), uid);
        toast(`Unfollowed @${name}`, "info");
        break;
      case "remove":
        setLoading(btn, false);
        if (!(await confirmDialog({ title: `Remove @${name}?`, message: "They will stop following you and chat will be disabled.", confirmText: "Remove", danger: true }))) return;
        await removeConnection(uid, me());
        toast(`Removed @${name}`, "info");
        break;
    }
  } catch (err) {
    console.error("follow action", act, err);
    toast(friendlyError(err), "error", 5000);
  } finally {
    setLoading(btn, false);
  }
}

/* ------------------------------- listeners -------------------------------- */
export function startFollow(uid) {
  stopFollow();
  let firstIncoming = true;
  const fail = (what) => (err) => {
    console.error(what, err);
    toast(`Couldn't load ${what}. ${friendlyError(err)}`, "error", 7000);
  };

  unsubs.push(onSnapshot(query(collection(db, "followRequests"), where("receiverId", "==", uid)), (snap) => {
    if (!firstIncoming) {
      snap.docChanges().forEach(async (c) => {
        const d = c.doc.data();
        if (c.type === "added" && d.status === "pending") {
          const u = await fetchUser(d.senderId);
          toast(`@${u?.username || "Someone"} sent you a follow request`, "info", 5000, () => cb.onOpenRequests());
        }
      });
    }
    firstIncoming = false;
    incoming.clear();
    snap.forEach((d) => incoming.set(d.data().senderId, { id: d.id, ...d.data() }));
    changed();
  }, fail("follow requests")));

  unsubs.push(onSnapshot(query(collection(db, "followRequests"), where("senderId", "==", uid)), (snap) => {
    outgoing.clear();
    snap.forEach((d) => outgoing.set(d.data().receiverId, { id: d.id, ...d.data() }));
    changed();
  }, fail("sent requests")));

  unsubs.push(onSnapshot(query(collection(db, "connections"), where("user1", "==", uid)), (snap) => {
    following.clear();
    snap.forEach((d) => following.add(d.data().user2));
    changed();
  }, fail("following list")));

  unsubs.push(onSnapshot(query(collection(db, "connections"), where("user2", "==", uid)), (snap) => {
    followers.clear();
    snap.forEach((d) => followers.add(d.data().user1));
    changed();
  }, fail("followers list")));
}

export function stopFollow() {
  unsubs.forEach((u) => u());
  unsubs = [];
  incoming.clear(); outgoing.clear(); following.clear(); followers.clear();
  searchResults = []; searchTerm = "";
  changed();
}

function changed() {
  const n = pendingIncoming().length;
  cb.onBadge(n);
  const badge = $("#tab-badge-requests");
  if (badge) { badge.textContent = n; badge.hidden = n === 0; }
  listeners.forEach((fn) => fn());
  renderRequestsView();
  renderSearch();
}

/* --------------------------------- views ---------------------------------- */
const personRow = (u, uid, actions, sub) => `
  <div class="person">
    <button class="person-main" data-act="view" data-uid="${uid}">
      ${avatar(u, "md")}
      <span class="person-info"><strong>@${esc(u?.username || "unknown")}</strong><small>${esc(sub ?? u?.bio ?? "")}</small></span>
    </button>
    <div class="person-actions">${actions}</div>
  </div>`;
const emptyBlock = (ic, title, text) =>
  `<div class="empty-block">${icon(ic, "empty-ic")}<h4>${title}</h4><p>${text}</p></div>`;

async function renderRequestsView() {
  const box = $("#follow-content");
  if (!box) return;
  const token = ++renderToken;
  const inc = pendingIncoming().sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
  const out = [...outgoing.values()].filter((r) => r.status === "pending");
  const list = tab === "following" ? [...following] : tab === "followers" ? [...followers] : [];
  const needed = tab === "requests" ? [...inc.map((r) => r.senderId), ...out.map((r) => r.receiverId)] : list;
  await Promise.all(needed.map((u) => fetchUser(u)));
  if (token !== renderToken) return; // a newer render superseded this one
  const U = (uid) => userCache.get(uid);
  let html = "";

  if (tab === "requests") {
    if (!inc.length && !out.length)
      html = emptyBlock("user-plus", "No pending requests", "Search for people by username and send a follow request to start chatting.");
    if (inc.length)
      html += `<h5 class="section-title">Received</h5>` + inc.map((r) =>
        personRow(U(r.senderId), r.senderId, actBtn("accept", r.senderId, "Accept") + actBtn("reject", r.senderId, "Decline", "btn-ghost"), "wants to follow you")).join("");
    if (out.length)
      html += `<h5 class="section-title">Sent</h5>` + out.map((r) =>
        personRow(U(r.receiverId), r.receiverId, actBtn("cancel", r.receiverId, "Cancel", "btn-ghost"), "waiting for a response")).join("");
  } else if (!list.length) {
    html = tab === "following"
      ? emptyBlock("user", "Not following anyone yet", "People whose requests were accepted show up here.")
      : emptyBlock("user", "No followers yet", "When someone's follow request is accepted, they appear here.");
  } else {
    const second = tab === "following" ? ["unfollow", "Unfollow"] : ["remove", "Remove"];
    html = list.map((uid) => personRow(
      U(uid), uid,
      actBtn("message", uid, `${icon("chat")} Message`) + actBtn(second[0], uid, second[1], "btn-ghost"),
    )).join("");
  }
  box.innerHTML = html;
}

function renderSearch() {
  const box = $("#search-results");
  if (!box) return;
  if (!searchTerm) { box.innerHTML = emptyBlock("search", "Find people", "Type a username to look someone up."); return; }
  if (!searchResults.length) {
    box.innerHTML = emptyBlock("search", "No users found", `Nobody matches "${esc(searchTerm)}". Check the spelling.`);
    return;
  }
  box.innerHTML = searchResults.map((u) => personRow(u, u.id, relationshipButtons(u.id))).join("");
}

async function runSearch(raw) {
  const term = raw.trim().toLowerCase().replace(/^@/, "");
  searchTerm = term;
  const box = $("#search-results");
  if (!term) { searchResults = []; renderSearch(); return; }
  box.innerHTML = spinner();
  try {
    const snap = await getDocs(query(
      collection(db, "users"),
      where("usernameLower", ">=", term), where("usernameLower", "<=", term + "\uf8ff"),
      orderBy("usernameLower"), limit(20),
    ));
    if (term !== searchTerm) return; // a newer search is in flight
    searchResults = snap.docs.filter((d) => d.id !== me()).map((d) => {
      const u = { id: d.id, ...d.data() };
      userCache.set(d.id, u);
      return u;
    });
    renderSearch();
  } catch (err) {
    console.error("search", err);
    box.innerHTML = emptyBlock("search", "Search failed", esc(friendlyError(err)));
  }
}

/* ---------------------------------- init ---------------------------------- */
export function showRequestsTab() {
  tab = "requests";
  $$("#follow-tabs .tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === "requests"));
  renderRequestsView();
}

export function initFollow(callbacks) {
  cb = { ...cb, ...callbacks };

  $("#follow-tabs").addEventListener("click", (e) => {
    const t = e.target.closest("[data-tab]");
    if (!t) return;
    tab = t.dataset.tab;
    $$("#follow-tabs .tab").forEach((x) => x.classList.toggle("active", x === t));
    renderRequestsView();
  });
  $("#search-input").addEventListener("input", debounce((e) => runSearch(e.target.value), 300));
  $("#search-form").addEventListener("submit", (e) => { e.preventDefault(); runSearch($("#search-input").value); });

  const delegate = (e) => {
    const b = e.target.closest("[data-act]");
    if (b) performAction(b.dataset.act, b.dataset.uid, b);
  };
  $("#view-requests").addEventListener("click", delegate);
  $("#search-results").addEventListener("click", delegate);
  renderSearch();
  renderRequestsView();
}

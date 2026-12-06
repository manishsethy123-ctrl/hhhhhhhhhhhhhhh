/* Real-time chat: conversation list, messages, typing, read receipts, images, notifications */
import { db, storage } from "../firebase-config.js";
import {
  collection, doc, query, where, orderBy, limit, limitToLast, onSnapshot,
  getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, increment,
} from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { isConnected, getConnectedUids, onFollowUpdate } from "../follow/follow.js";
import {
  $, esc, icon, avatar, avatarWithStatus, userCache, fetchUser, chatIdFor, ms, timeShort, dayLabel, listTime,
  statusText, isOnline, toast, confirmDialog, friendlyError,
} from "../utils.js";
import { validateImage } from "../profile/profile.js";

let cb = { onViewProfile() {}, onUnread() {} };
let me = null;
const chats = new Map();      // peerUid -> chat doc
const watchers = new Map();   // peerUid -> unsubscribe (live presence)
const requested = new Set();  // user docs already requested
let unsubChats = null, unsubMsgs = null, unsubFollow = null, tick = null;
let active = null;            // { uid, id }
let msgs = [];
let firstChatSnap = true;
let typingTimer = null, iTyping = false, marking = false, renderQueued = false;

const EMOJIS = "😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 😎 🤩 🥳 😏 😒 😞 😔 😕 🙁 😣 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 😱 😨 😰 😓 🤗 🤔 🤭 🤫 😶 😐 🙄 😴 🤤 😷 🤒 🤢 🥴 😈 👻 💀 👽 🤖 🙈 🙉 🙊 👍 👎 👌 ✌️ 🤞 🤟 🤘 👏 🙌 🙏 💪 👋 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 💕 💖 🔥 ✨ 🎉 🎂 ☕ 🍕 🌹 ⭐ 💯 ✅".split(" ");
const previewOf = (m) => (m?.text ? m.text : m ? "📷 Photo" : "");
const unreadOf = (c) => c?.unread?.[me] || 0;

/* ------------------------------ lifecycle -------------------------------- */
export function startChat(uid) {
  stopChat();
  me = uid;
  firstChatSnap = true;

  unsubChats = onSnapshot(query(collection(db, "chats"), where("participants", "array-contains", uid)), (snap) => {
    snap.docChanges().forEach((ch) => {
      const data = { id: ch.doc.id, ...ch.doc.data({ serverTimestamps: "estimate" }) };
      const peer = data.participants.find((p) => p !== me);
      if (!peer) return;
      if (ch.type === "removed") { chats.delete(peer); return; }
      const prev = chats.get(peer);
      chats.set(peer, data);
      watchPeer(peer);
      const lm = data.lastMessage;
      if (!firstChatSnap && lm && lm.senderId !== me && ms(prev?.lastMessage?.timestamp) !== ms(lm.timestamp)) notifyIncoming(peer, lm);
    });
    firstChatSnap = false;
    refreshHeader();
    updateUnread();
    queueRender();
    if (active && unreadOf(chats.get(active.uid)) > 0) markSeen();
  }, (err) => {
    console.error("chats listener", err);
    toast(`Couldn't load conversations. ${friendlyError(err)}`, "error", 7000);
  });

  unsubFollow = onFollowUpdate(() => {
    getConnectedUids().forEach(watchPeer);
    updateComposerState();
    queueRender();
  });
  tick = setInterval(() => { queueRender(); refreshHeader(); }, 30000); // refresh "last seen" text
}

export function stopChat() {
  unsubChats?.(); unsubFollow?.(); unsubMsgs?.();
  unsubChats = unsubFollow = unsubMsgs = null;
  clearInterval(tick);
  watchers.forEach((u) => u());
  watchers.clear(); requested.clear(); chats.clear();
  active = null; msgs = []; me = null; iTyping = false;
  $("#chat-room").hidden = true;
  $("#chat-empty").hidden = false;
  $("#app").classList.remove("chat-open");
  $("#chat-list").innerHTML = "";
  document.title = "CHATLY";
}

function watchPeer(uid) {
  if (watchers.has(uid)) return;
  watchers.set(uid, onSnapshot(doc(db, "users", uid), (s) => {
    if (!s.exists()) return;
    userCache.set(uid, { id: uid, ...s.data({ serverTimestamps: "estimate" }) });
    if (active?.uid === uid) refreshHeader();
    queueRender();
  }, () => {}));
}

function ensureUsers(uids) {
  uids.forEach((u) => {
    if (userCache.has(u) || requested.has(u)) return;
    requested.add(u);
    fetchUser(u).then(queueRender);
  });
}

/* ------------------------------ conversation list ------------------------- */
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderChatList(); });
}

function renderChatList() {
  const box = $("#chat-list");
  if (!me) return;
  const term = $("#chat-filter").value.trim().toLowerCase().replace(/^@/, "");
  const convs = [...chats.entries()].filter(([, c]) => c.lastMessage).sort((a, b) => ms(b[1].updatedAt) - ms(a[1].updatedAt));
  const convoSet = new Set(convs.map(([u]) => u));
  const fresh = getConnectedUids().filter((u) => !convoSet.has(u));
  ensureUsers([...convoSet, ...fresh]);
  const match = (uid) => !term || (userCache.get(uid)?.username || "").toLowerCase().includes(term);

  const convHtml = convs.filter(([u]) => match(u)).map(([uid, c]) => {
    const u = userCache.get(uid);
    const lm = c.lastMessage;
    const n = unreadOf(c);
    const typing = c.typing?.[uid];
    const preview = typing ? '<span class="typing-text">typing…</span>' : `${lm.senderId === me ? "You: " : ""}${esc(previewOf(lm))}`;
    return `<button class="chat-item ${active?.uid === uid ? "active" : ""}" data-open-chat="${uid}">
      ${avatarWithStatus(u, "md")}
      <span class="chat-item-body">
        <span class="chat-item-top"><strong>@${esc(u?.username || "…")}</strong><time>${listTime(lm.timestamp)}</time></span>
        <span class="chat-item-bottom"><span class="preview ${n ? "bold" : ""}">${preview}</span>${n ? `<span class="unread">${n > 99 ? "99+" : n}</span>` : ""}</span>
      </span></button>`;
  }).join("");

  const freshHtml = fresh.filter(match).map((uid) => {
    const u = userCache.get(uid);
    return `<button class="chat-item" data-open-chat="${uid}">
      ${avatarWithStatus(u, "md")}
      <span class="chat-item-body">
        <span class="chat-item-top"><strong>@${esc(u?.username || "…")}</strong></span>
        <span class="chat-item-bottom"><span class="preview">Say hello 👋</span></span>
      </span></button>`;
  }).join("");

  let html = "";
  if (convHtml) html += convHtml;
  if (freshHtml) html += `<h5 class="section-title">Start a conversation</h5>${freshHtml}`;
  if (!html) {
    html = term
      ? `<div class="empty-block">${icon("search", "empty-ic")}<h4>No matches</h4><p>No conversation matches "${esc(term)}".</p></div>`
      : `<div class="empty-block">${icon("chat", "empty-ic")}<h4>No conversations yet</h4><p>Follow someone and get accepted, or accept a request, to start chatting.</p></div>`;
  }
  box.innerHTML = html;
}

/* --------------------------------- notifications -------------------------- */
async function notifyIncoming(peer, lm) {
  if (active?.uid === peer && !document.hidden) return;
  const u = await fetchUser(peer);
  const name = `@${u?.username || "Someone"}`;
  const body = previewOf(lm);
  const open = () => { window.focus(); openChat(peer); };
  toast(`${name}: ${body}`, "message", 5000, open);
  if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
    try {
      const n = new Notification(name, { body, tag: peer });
      n.onclick = () => { open(); n.close(); };
    } catch { /* some mobile browsers only allow service-worker notifications */ }
  }
}

function updateUnread() {
  let total = 0;
  chats.forEach((c) => (total += unreadOf(c)));
  cb.onUnread(total);
  document.title = total ? `(${total}) CHATLY` : "CHATLY";
}

/* --------------------------------- open / close --------------------------- */
async function ensureChat(peer, id) {
  const r = doc(db, "chats", id);
  if ((await getDoc(r)).exists()) return;
  const [a, b] = [me, peer].sort();
  try {
    await setDoc(r, {
      participants: [a, b], createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      unread: { [a]: 0, [b]: 0 }, typing: { [a]: false, [b]: false },
    });
  } catch (err) {
    if (!(await getDoc(r)).exists()) throw err; // the other user may have created it at the same moment
  }
}

export async function openChat(peer) {
  if (!me) return;
  if (!isConnected(peer)) { toast("You can only chat with accepted followers or people you follow.", "error"); return; }
  const id = chatIdFor(me, peer);
  if (active?.id === id) { $("#app").classList.add("chat-open"); return; }
  leaveRoom();
  active = { uid: peer, id };
  msgs = [];
  $("#chat-empty").hidden = true;
  $("#chat-room").hidden = false;
  $("#app").classList.add("chat-open");
  $("#messages").dataset.chat = "";
  $("#messages").innerHTML = '<div class="spinner-block"><span class="spinner"></span></div>';
  $("#msg-input").value = "";
  autosize();
  $("#emoji-panel").hidden = true;
  await fetchUser(peer);
  refreshHeader();
  updateComposerState();
  queueRender();
  try { await ensureChat(peer, id); } catch (err) {
    console.error(err);
    toast(friendlyError(err), "error", 6000);
    closeChat();
    return;
  }
  if (active?.id !== id) return;

  unsubMsgs = onSnapshot(
    query(collection(db, "messages", id, "items"), orderBy("timestamp", "asc"), limitToLast(150)),
    (snap) => {
      if (active?.id !== id) return;
      msgs = snap.docs.map((d) => ({ id: d.id, pending: d.metadata.hasPendingWrites, ...d.data({ serverTimestamps: "estimate" }) }));
      renderMessages();
      markSeen();
    },
    (err) => { console.error("messages listener", err); toast(`Couldn't load messages. ${friendlyError(err)}`, "error", 7000); },
  );
  if (matchMedia("(hover:hover)").matches) $("#msg-input").focus();
}

function leaveRoom() {
  if (iTyping) setTyping(false);
  clearTimeout(typingTimer);
  unsubMsgs?.(); unsubMsgs = null;
}

export function closeChat() {
  leaveRoom();
  active = null; msgs = [];
  $("#chat-room").hidden = true;
  $("#chat-empty").hidden = false;
  $("#app").classList.remove("chat-open");
  queueRender();
}

/* --------------------------------- header --------------------------------- */
function refreshHeader() {
  if (!active) return;
  const u = userCache.get(active.uid);
  $("#chat-peer-avatar").innerHTML = avatarWithStatus(u, "md");
  $("#chat-peer-name").textContent = u ? `@${u.username}` : "…";
  const typing = chats.get(active.uid)?.typing?.[active.uid];
  const st = $("#chat-peer-status");
  st.textContent = typing ? "typing…" : statusText(u);
  st.classList.toggle("online", !!typing || isOnline(u));
  // typing bubble inside the message list
  const box = $("#messages");
  const existing = $("#typing-bubble");
  if (typing && !existing && box.dataset.chat === active.id) {
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    box.insertAdjacentHTML("beforeend", typingBubble());
    if (near) box.scrollTop = box.scrollHeight;
  } else if (!typing && existing) existing.remove();
}
const typingBubble = () => '<div class="msg in" id="typing-bubble"><div class="bubble typing"><i></i><i></i><i></i></div></div>';

function updateComposerState() {
  const blocked = !!active && !isConnected(active.uid);
  $("#composer-blocked").hidden = !blocked;
  $("#composer").hidden = blocked;
  if (blocked) $("#composer-blocked-text").textContent = `You're no longer connected with @${userCache.get(active.uid)?.username || "this user"}. Send a follow request to chat again.`;
}

/* --------------------------------- messages ------------------------------- */
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\u200d|\ufe0f|\s){1,6}$/u;

function bubble(m, isLastOwn) {
  const mine = m.senderId === me;
  const img = m.imageUrl ? `<img class="msg-img" src="${esc(m.imageUrl)}" data-lightbox alt="Shared image" loading="lazy">` : "";
  const txt = m.text ? `<p class="msg-text ${EMOJI_ONLY.test(m.text) && !m.imageUrl ? "big-emoji" : ""}">${esc(m.text)}</p>` : "";
  const ticks = mine ? (m.pending ? icon("clock", "tick") : m.seen ? icon("check-double", "tick seen") : icon("check", "tick")) : "";
  return `<div class="msg ${mine ? "out" : "in"}" data-id="${m.id}">
    ${mine ? `<button class="msg-del" data-del="${m.id}" title="Delete message" aria-label="Delete message">${icon("trash")}</button>` : ""}
    <div class="bubble ${m.imageUrl ? "has-img" : ""}">${img}${txt}<span class="meta"><time>${timeShort(m.timestamp)}</time>${ticks}</span></div>
    ${isLastOwn && m.seen ? '<span class="seen-label">Seen</span>' : ""}
  </div>`;
}

function renderMessages() {
  if (!active) return;
  const box = $("#messages");
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const firstPaint = box.dataset.chat !== active.id;
  const lastOwnIdx = msgs.map((m) => m.senderId === me).lastIndexOf(true);
  let html = "", lastDay = "";
  if (!msgs.length) html = `<div class="messages-empty">${icon("chat", "empty-ic")}<h4>No messages yet</h4><p>Say hello to @${esc(userCache.get(active.uid)?.username || "them")}.</p></div>`;
  msgs.forEach((m, i) => {
    const day = dayLabel(m.timestamp);
    if (day !== lastDay) { html += `<div class="day-sep"><span>${day}</span></div>`; lastDay = day; }
    html += bubble(m, i === lastOwnIdx);
  });
  if (chats.get(active.uid)?.typing?.[active.uid]) html += typingBubble();
  box.innerHTML = html;
  box.dataset.chat = active.id;
  if (firstPaint || near || msgs.at(-1)?.senderId === me) box.scrollTop = box.scrollHeight;
}

/** Mark the peer's messages as seen and reset my unread counter */
async function markSeen() {
  if (!active || document.hidden || marking) return;
  const { id, uid } = active;
  const unseen = msgs.filter((m) => m.senderId === uid && !m.seen && !m.pending);
  const needReset = unreadOf(chats.get(uid)) > 0;
  if (!unseen.length && !needReset) return;
  marking = true;
  try {
    if (unseen.length) {
      const b = writeBatch(db);
      unseen.forEach((m) => b.update(doc(db, "messages", id, "items", m.id), { seen: true }));
      await b.commit();
    }
    if (needReset) await updateDoc(doc(db, "chats", id), { [`unread.${me}`]: 0 });
  } catch (err) {
    console.error("markSeen", err);
  } finally {
    marking = false;
  }
}

/* --------------------------------- sending -------------------------------- */
async function sendMessage({ chatId, peer, text, imageUrl = "" }) {
  const msgRef = doc(collection(db, "messages", chatId, "items"));
  const batch = writeBatch(db);
  batch.set(msgRef, { senderId: me, text, imageUrl, timestamp: serverTimestamp(), seen: false });
  batch.update(doc(db, "chats", chatId), {
    lastMessage: { text: text || (imageUrl ? "📷 Photo" : ""), senderId: me, timestamp: serverTimestamp() },
    updatedAt: serverTimestamp(),
    [`unread.${peer}`]: increment(1),
    [`typing.${me}`]: false,
  });
  await batch.commit();
}

async function handleSend() {
  const input = $("#msg-input");
  const text = input.value.trim();
  if (!text || !active) return;
  if (!isConnected(active.uid)) return toast("You're not connected with this user.", "error");
  if (text.length > 2000) return toast("Message is too long (max 2000 characters).", "error");
  const { id, uid } = active;
  input.value = "";
  autosize();
  clearTimeout(typingTimer);
  iTyping = false;
  try {
    await sendMessage({ chatId: id, peer: uid, text });
  } catch (err) {
    console.error("send", err);
    if (active?.id === id && !input.value) input.value = text;
    autosize();
    toast(`Message not sent. ${friendlyError(err)}`, "error", 6000);
  }
}

async function handleImage(file) {
  if (!file || !active) return;
  const err = validateImage(file);
  if (err) return toast(err, "error");
  if (!isConnected(active.uid)) return toast("You're not connected with this user.", "error");
  const { id, uid } = active;
  const bar = $("#upload-bar");
  bar.hidden = false;
  try {
    const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "jpg";
    const r = ref(storage, `chatImages/${id}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`);
    await uploadBytes(r, file, { contentType: file.type });
    await sendMessage({ chatId: id, peer: uid, text: "", imageUrl: await getDownloadURL(r) });
  } catch (e) {
    console.error("image upload", e);
    toast(`Image not sent. ${friendlyError(e)}`, "error", 6000);
  } finally {
    bar.hidden = true;
    $("#image-input").value = "";
  }
}

async function handleDelete(msgId) {
  if (!active) return;
  const ok = await confirmDialog({ title: "Delete message?", message: "This removes the message for both of you. It can't be undone.", confirmText: "Delete", danger: true });
  if (!ok || !active) return;
  const { id } = active;
  const wasLast = msgs.at(-1)?.id === msgId;
  try {
    await deleteDoc(doc(db, "messages", id, "items", msgId));
    if (wasLast) { // keep the chat-list preview accurate
      const s = await getDocs(query(collection(db, "messages", id, "items"), orderBy("timestamp", "desc"), limit(1)));
      const d = s.docs[0]?.data();
      await updateDoc(doc(db, "chats", id), {
        lastMessage: d ? { text: d.text || "📷 Photo", senderId: d.senderId, timestamp: d.timestamp } : null,
      });
    }
    toast("Message deleted", "success", 2200);
  } catch (err) {
    console.error("delete", err);
    toast(`Couldn't delete. ${friendlyError(err)}`, "error");
  }
}

/* ---------------------------------- typing -------------------------------- */
function setTyping(v) {
  iTyping = v;
  if (!active) return;
  updateDoc(doc(db, "chats", active.id), { [`typing.${me}`]: v }).catch(() => {});
}
function onTypingInput() {
  if (!active) return;
  if (!iTyping) setTyping(true);
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => setTyping(false), 2000);
}

function autosize() {
  const i = $("#msg-input");
  i.style.height = "auto";
  i.style.height = Math.min(i.scrollHeight, 140) + "px";
}

/* ----------------------------------- init --------------------------------- */
export function initChat(callbacks) {
  cb = { ...cb, ...callbacks };
  const input = $("#msg-input");

  $("#chat-filter").addEventListener("input", queueRender);
  $("#chat-list").addEventListener("click", (e) => {
    const b = e.target.closest("[data-open-chat]");
    if (b) openChat(b.dataset.openChat);
  });
  $("#chat-back").addEventListener("click", closeChat);
  $("#chat-peer").addEventListener("click", () => active && cb.onViewProfile(active.uid));

  input.addEventListener("input", () => { autosize(); onTypingInput(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); handleSend(); }
  });
  input.addEventListener("blur", () => { if (iTyping) { clearTimeout(typingTimer); setTyping(false); } });
  $("#send-btn").addEventListener("click", handleSend);
  $("#attach-btn").addEventListener("click", () => $("#image-input").click());
  $("#image-input").addEventListener("change", (e) => handleImage(e.target.files[0]));

  // emoji picker
  const panel = $("#emoji-panel");
  panel.innerHTML = EMOJIS.map((e) => `<button type="button" class="emoji" data-emoji="${e}">${e}</button>`).join("");
  $("#emoji-btn").addEventListener("click", (e) => { e.stopPropagation(); panel.hidden = !panel.hidden; });
  panel.addEventListener("click", (e) => {
    const b = e.target.closest("[data-emoji]");
    if (!b) return;
    const s = input.selectionStart ?? input.value.length;
    input.setRangeText(b.dataset.emoji, s, input.selectionEnd ?? s, "end");
    input.focus();
    autosize();
    onTypingInput();
  });
  document.addEventListener("click", (e) => { if (!panel.contains(e.target)) panel.hidden = true; });

  // message actions
  $("#messages").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del]");
    if (del) return handleDelete(del.dataset.del);
    const img = e.target.closest("[data-lightbox]");
    if (img) { $("#lightbox-img").src = img.src; $("#lightbox").classList.add("open"); }
  });
  $("#lightbox").addEventListener("click", () => $("#lightbox").classList.remove("open"));

  document.addEventListener("visibilitychange", () => { if (!document.hidden) markSeen(); });
  window.addEventListener("focus", markSeen);
  window.addEventListener("pagehide", () => { if (iTyping) setTyping(false); });
}

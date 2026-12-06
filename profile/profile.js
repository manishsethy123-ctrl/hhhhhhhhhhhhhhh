/* Profiles: setup/edit, avatar upload, unique usernames, presence, profile viewer */
import { db, storage, auth } from "../firebase-config.js";
import { doc, getDoc, setDoc, updateDoc, runTransaction, serverTimestamp } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { relationshipButtons, performAction, onFollowUpdate } from "../follow/follow.js";
import {
  $, state, userCache, fetchUser, esc, avatar, avatarWithStatus, isOnline, statusText, toDate,
  toast, setLoading, openModal, closeModal, spinner, friendlyError,
} from "../utils.js";

let cb = { onSetupDone() {}, onProfileUpdated() {}, onEditOwn() {} };
let modalUid = null;
const USERNAME_RE = /^[A-Za-z0-9_.]{3,20}$/;
const MAX_IMG = 5 * 1024 * 1024;

export function validateImage(file) {
  if (!file.type.startsWith("image/")) return "Please choose an image file.";
  if (file.size > MAX_IMG) return "Image must be smaller than 5 MB.";
  return null;
}

/* ------------------------------ load / save ------------------------------- */
/** Called after login. Stores the phone number privately and loads the public profile (null = new user). */
export async function loadMyProfile(user) {
  // Phone numbers live in a private, owner-only document – never in the public profile.
  await setDoc(doc(db, "userPrivate", user.uid),
    { phoneNumber: user.phoneNumber, updatedAt: serverTimestamp() }, { merge: true });
  const snap = await getDoc(doc(db, "users", user.uid));
  state.profile = snap.exists() ? { id: user.uid, ...snap.data() } : null;
  if (state.profile) userCache.set(user.uid, state.profile);
  return state.profile;
}

async function saveProfile({ username, bio, file }) {
  if (!USERNAME_RE.test(username)) throw new Error("Username must be 3–20 characters: letters, numbers, dot or underscore.");
  if (bio.length > 150) throw new Error("Bio is too long (max 150 characters).");
  const uid = auth.currentUser.uid;
  const lower = username.toLowerCase();

  const nameSnap = await getDoc(doc(db, "usernames", lower));
  if (nameSnap.exists() && nameSnap.data().uid !== uid) throw new Error("That username is already taken.");

  let photo = state.profile?.profilePicture || "";
  if (file) {
    const r = ref(storage, `profilePictures/${uid}/avatar`);
    await uploadBytes(r, file, { contentType: file.type });
    photo = `${await getDownloadURL(r)}&v=${Date.now()}`; // cache-bust after replacing the picture
  }

  // Atomic: reserve the username + write the profile in a single transaction
  await runTransaction(db, async (tx) => {
    const userRef = doc(db, "users", uid);
    const nameRef = doc(db, "usernames", lower);
    const [uSnap, nSnap] = await Promise.all([tx.get(userRef), tx.get(nameRef)]);
    if (nSnap.exists() && nSnap.data().uid !== uid) throw new Error("That username is already taken.");
    const oldLower = uSnap.exists() ? uSnap.data().usernameLower : null;
    if (!nSnap.exists()) tx.set(nameRef, { uid });
    if (oldLower && oldLower !== lower) tx.delete(doc(db, "usernames", oldLower));
    if (uSnap.exists()) {
      tx.update(userRef, { username, usernameLower: lower, bio, profilePicture: photo });
    } else {
      tx.set(userRef, {
        username, usernameLower: lower, bio, profilePicture: photo,
        createdAt: serverTimestamp(), lastSeen: serverTimestamp(), online: true,
      });
    }
  });
  state.profile = await fetchUser(uid, true);
}

/* --------------------------------- forms ---------------------------------- */
function bindProfileForm(form, isSetup) {
  const q = (s) => $(s, form);
  const nameIn = q(".js-username"), bioIn = q(".js-bio"), fileIn = q(".js-file");
  const preview = q(".js-preview"), count = q(".js-bio-count"), submit = q(".js-submit");
  let picked = null;

  fileIn.addEventListener("change", () => {
    const f = fileIn.files[0];
    if (!f) return;
    const err = validateImage(f);
    if (err) { toast(err, "error"); fileIn.value = ""; return; }
    picked = f;
    preview.innerHTML = `<img src="${URL.createObjectURL(f)}" alt="Selected profile picture">`;
  });
  bioIn.addEventListener("input", () => (count.textContent = `${bioIn.value.length}/150`));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setLoading(submit, true);
    try {
      await saveProfile({ username: nameIn.value.trim(), bio: bioIn.value.trim(), file: picked });
      picked = null;
      fileIn.value = "";
      toast(isSetup ? "Welcome to CHATLY!" : "Profile updated", "success");
      isSetup ? cb.onSetupDone() : cb.onProfileUpdated();
    } catch (err) {
      console.error("saveProfile", err);
      toast(err.code ? friendlyError(err) : err.message, "error", 5000);
    } finally {
      setLoading(submit, false);
    }
  });
}

/** Fills both profile forms from state.profile */
export function fillProfileForms() {
  const p = state.profile;
  for (const [sel, isEdit] of [["#profile-setup-form", false], ["#profile-edit-form", true]]) {
    const f = $(sel);
    $(".js-username", f).value = isEdit ? p?.username || "" : "";
    $(".js-bio", f).value = isEdit ? p?.bio || "" : "";
    $(".js-bio-count", f).textContent = `${$(".js-bio", f).value.length}/150`;
    $(".js-preview", f).innerHTML = avatar(isEdit ? p : { username: "?" }, "xl");
  }
}

/* -------------------------------- presence -------------------------------- */
let heartbeat = null;
let presenceHandlers = null;

export function startPresence(uid) {
  stopPresence(false);
  const r = doc(db, "users", uid);
  const set = (online) => updateDoc(r, { online, lastSeen: serverTimestamp() }).catch(() => {});
  set(true);
  heartbeat = setInterval(() => { if (!document.hidden) set(true); }, 60000);
  const onVis = () => set(!document.hidden);
  const onOff = () => set(false);
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onOff);
  presenceHandlers = { onVis, onOff, set };
}

export async function stopPresence(markOffline = true) {
  clearInterval(heartbeat);
  if (!presenceHandlers) return;
  const h = presenceHandlers;
  presenceHandlers = null;
  document.removeEventListener("visibilitychange", h.onVis);
  window.removeEventListener("pagehide", h.onOff);
  if (markOffline) await h.set(false);
}

/* ----------------------------- profile viewer ----------------------------- */
function renderModal(u) {
  const mine = u.id === state.user.uid;
  const joined = toDate(u.createdAt);
  $("#profile-modal-body").innerHTML = `
    <div class="pm-cover"></div>
    <div class="pm-avatar">${avatarWithStatus(u, "xl")}</div>
    <h3 class="pm-name">@${esc(u.username)}</h3>
    <p class="pm-status ${isOnline(u) ? "online" : ""}">${esc(statusText(u))}</p>
    <p class="pm-bio">${u.bio ? esc(u.bio) : '<span class="muted">No bio yet.</span>'}</p>
    ${joined ? `<p class="pm-joined">Joined ${joined.toLocaleDateString([], { month: "long", year: "numeric" })}</p>` : ""}
    <div class="pm-actions">${mine ? '<button class="btn btn-primary" data-pm="edit">Edit profile</button>' : relationshipButtons(u.id)}</div>`;
}

export async function openProfileModal(uid) {
  modalUid = uid;
  openModal("profile-modal");
  $("#profile-modal-body").innerHTML = spinner();
  const u = await fetchUser(uid, true);
  if (modalUid !== uid) return;
  if (!u) { $("#profile-modal-body").innerHTML = '<p class="muted center pad">This user could not be found.</p>'; return; }
  renderModal(u);
}

export function initProfile(callbacks) {
  cb = { ...cb, ...callbacks };
  bindProfileForm($("#profile-setup-form"), true);
  bindProfileForm($("#profile-edit-form"), false);

  $("#profile-modal-body").addEventListener("click", (e) => {
    const b = e.target.closest("[data-act],[data-pm]");
    if (!b) return;
    if (b.dataset.pm === "edit") { closeModal("profile-modal"); cb.onEditOwn(); return; }
    performAction(b.dataset.act, b.dataset.uid, b);
  });
  // keep the open profile's buttons in sync with follow state
  onFollowUpdate(() => {
    if (modalUid && $("#profile-modal").classList.contains("open") && userCache.get(modalUid)) renderModal(userCache.get(modalUid));
  });
}

# CHATLY – live chat with phone-OTP login, follow requests and real-time messaging

Plain HTML + CSS + vanilla JavaScript (ES modules) on the Firebase modular SDK **v12** (loaded from Google's CDN, version set in one place: the `importmap` in `index.html`). No framework, no build step.

```
CHATLY/
├── index.html            UI shell (screens, icons, modals)
├── style.css             design system, light/dark theme, responsive layout
├── script.js             app entry: screens, navigation, theme, wiring
├── firebase-config.js    Firebase init  ← paste your keys here
├── utils.js              shared helpers (toasts, modals, formatting, user cache)
├── auth/authentication.js   phone + OTP + reCAPTCHA + resend countdown
├── profile/profile.js       profile setup/edit, unique usernames, presence, profile viewer
├── follow/follow.js         search, follow requests, followers/following
├── chat/chat.js             conversations, messages, typing, seen, images, notifications
├── firestore.rules       Firestore security rules   ← publish these
├── storage.rules         Storage security rules     ← publish these
├── firebase.json         Hosting + rules deployment config
└── README.md
```

---

## 1. Create the Firebase project
1. Go to <https://console.firebase.google.com> and sign in with a Google account.
2. **Create a project** → name it (e.g. `chatly`) → Google Analytics is optional → **Create project**.
3. On the project overview click the **Web** icon `</>` → give the app a nickname → **Register app**
   (tick "Also set up Firebase Hosting" if you want to deploy later).
4. Firebase shows a `firebaseConfig` object. Copy it.

## 2. Add your config
Open `firebase-config.js` and replace the `YOUR_...` values with the ones you copied. The web config is not a secret; your data is protected by Authentication + the security rules below. **Never put a service-account key in this project.**

## 3. Enable Phone Authentication
1. Console → **Build → Authentication → Get started**.
2. **Sign-in method** tab → **Phone** → **Enable** → **Save**.
3. SMS: the free Spark plan has a small daily SMS allowance, so for development add **test numbers**:
   Authentication → Sign-in method → Phone → **Phone numbers for testing** → add e.g. `+91 99999 99999` with code `123456`.
   Test numbers send no SMS and are not rate limited, which makes them ideal for trying the app.
   Some regions may need an SMS-region policy to be allowed (Authentication → Settings → SMS region policy).

## 4. Authorized domains and reCAPTCHA
* Authentication → **Settings → Authorized domains**. `localhost` and your `*.firebaseapp.com` / `*.web.app` domains are there by default. **Add any custom domain** you use. If the domain is missing you'll see *"This domain is not authorised"*.
* reCAPTCHA is handled for you: CHATLY creates an **invisible `RecaptchaVerifier`** for every SMS request (and for "Resend"). You don't create keys manually. If verification fails, refresh the page.
* Phone auth does **not** work from `file://`. Serve the folder over `http://localhost` (step 7).

## 5. Create Firestore
1. Console → **Build → Firestore Database → Create database**.
2. Pick a location close to your users (it can't be changed later) → **Start in production mode** → **Enable**.
3. Open the **Rules** tab, paste the full contents of `firestore.rules`, and click **Publish**.

No manual indexes are needed: every query uses equality filters or a single-field range, and chats are sorted in the browser. If the console ever shows an "index required" link, click it.

## 6. Create Storage
1. Console → **Build → Storage → Get started**.
   *Google may ask you to upgrade the project to the pay-as-you-go **Blaze** plan before Storage can be enabled. This is a Firebase policy for new buckets; usage within the free quota is not billed, but check the current pricing page and set a budget alert.*
2. Choose production mode and a location → **Done**.
3. Open the **Rules** tab, paste the contents of `storage.rules`, and **Publish**.

## 7. Run locally
From the `CHATLY` folder, start any static server:
```bash
python3 -m http.server 5500          # or:  npx serve .
```
Open <http://localhost:5500>. Sign in with a real number, or with a test number from step 3.
To test chatting, open a second browser profile / private window and sign in with another number.

## 8. Deploy with Firebase Hosting
```bash
npm install -g firebase-tools
firebase login
firebase use --add            # pick your project
firebase deploy               # deploys hosting + firestore.rules + storage.rules
```
`firebase.json` already serves the project root and excludes the rules/README files. Your site will be live at `https://<project-id>.web.app`.

---

## Firestore data model
```
users/{uid}                    username, usernameLower, profilePicture, bio, createdAt, lastSeen, online
userPrivate/{uid}              phoneNumber, updatedAt            ← owner-only (phone is never public)
usernames/{usernameLower}      uid                               ← guarantees unique usernames
followRequests/{senderId_receiverId}   senderId, receiverId, status(pending|accepted|rejected), createdAt
connections/{followerId_followedId}    user1 (follower), user2 (followed), createdAt
chats/{uidA_uidB sorted}       participants[2], lastMessage{text,senderId,timestamp}, updatedAt, unread{uid:n}, typing{uid:bool}
messages/{chatId}/items/{id}   senderId, text, imageUrl, timestamp, seen
```
Differences from the sample structure in the brief, and why:
* **`phoneNumber` is in `userPrivate`**, not `users`, because `users` must be readable for search. This keeps phone numbers private.
* **`messages/{chatId}/items/{id}`** – Firestore paths alternate collection/document, so messages live in an `items` sub-collection.
* **`usernames`** is added so two people can't take the same username.
* Request/connection IDs are deterministic (`sender_receiver`) so rules can check them without extra reads and duplicates are impossible.

## How the main flows work
* **Login:** phone → invisible reCAPTCHA → SMS → 6-box OTP (paste/auto-advance) → `confirmationResult.confirm()`. OTPs are never stored by the app. First-time users are taken to profile setup, so the account is created automatically; returning users go straight to the dashboard.
* **Follow:** *Follow* creates `followRequests/A_B` (pending). B sees it live and **Accept** runs one atomic batch (request → `accepted` + `connections/A_B`); **Decline** sets `rejected`. Unfollow/Remove delete the connection, which immediately disables chatting.
* **Chat:** allowed only if a connection exists in either direction. Messages stream via `onSnapshot`; opening a chat marks the other person's messages `seen` and resets your unread badge; typing is a flag on the chat doc; online status is a flag plus a 60 s heartbeat (a user counts as online only if the heartbeat is < 2.5 min old, so closed tabs don't stay "online").

## Security summary (see `firestore.rules`)
* Everything requires authentication; the last rule denies anything not explicitly allowed.
* Users can only create/edit their own profile; username must match a strict pattern and be reserved in the same transaction.
* Only the **receiver** of a request can accept/reject it, only while pending, and only `status` can change. A connection can only be created in the same batch that accepts the request.
* Chats and messages: only participants can read; **sending requires an existing connection**; `senderId` must be the caller; message size/shape and server timestamps are validated; only the **recipient** can mark `seen`; only the **sender** can delete.
* Storage: profile pictures writable only by the owner (images < 5 MB); chat images only inside the two participants' chat folder.

Known limits worth knowing:
* Image URLs from `getDownloadURL` contain an unguessable token, so anyone *with the link* can open that image. Storage rules protect listing/uploading, not already-shared links.
* Presence/typing are client-reported, so a modified client could fake them (they carry no security weight).
* Browser notifications work while the tab is open (including in the background). Notifications with the app fully closed need a service worker + Cloud Functions, which is beyond this project's scope.

## Troubleshooting
| Problem | Fix |
|---|---|
| "Firebase isn't configured" banner | Fill in `firebase-config.js` |
| `auth/operation-not-allowed` | Enable Phone in Authentication → Sign-in method |
| `auth/unauthorized-domain` | Add the domain in Authentication → Settings → Authorized domains |
| `auth/invalid-app-credential` / captcha errors | Refresh; make sure you're on `http://localhost`, not `file://` |
| `auth/too-many-requests` / quota | Use a **test phone number**, or wait |
| "Permission denied by security rules" | Publish `firestore.rules` and `storage.rules` exactly as provided |
| "We couldn't load your account" screen | Almost always unpublished Firestore rules or a typo in the config |
| Search finds nobody | Users appear only after finishing profile setup; search is by username prefix |

## Suggested manual test checklist
1. Sign in as user A (test number), finish profile setup with a photo.
2. In a private window sign in as user B, finish setup.
3. A: Search → find B → **Follow**. B: Requests badge appears → **Accept**.
4. Both: Chats → "Start a conversation" lists the other person. Send text, emoji, an image.
5. Check typing indicator, ✓ → ✓✓ → "Seen", unread badge/title count, delete own message.
6. B: Followers → **Remove** A. A can no longer send; the composer is replaced by a notice.
7. Toggle dark mode, resize to phone width, log out and back in.

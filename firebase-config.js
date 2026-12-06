/* ==========================================================================
   CHATLY – Firebase initialisation
   --------------------------------------------------------------------------
   1. Create a Firebase project and a Web App (see README.md, step 1–2).
   2. Paste YOUR web-app config below.
   NOTE: A Firebase *web* config is not a secret – it only identifies your
   project. Real protection comes from Authentication + Security Rules.
   NEVER put service-account keys or admin credentials in frontend code.
   ========================================================================== */
import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";

const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
  appId: "YOUR_APP_ID",
};

export const isConfigured = !Object.values(firebaseConfig).some((v) => String(v).startsWith("YOUR_"));

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
auth.useDeviceLanguage();
export const db = getFirestore(app);
export const storage = getStorage(app);

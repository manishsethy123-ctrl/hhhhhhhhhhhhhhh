/* Phone-number + OTP authentication using Firebase Phone Auth */
import { auth } from "../firebase-config.js";
import { RecaptchaVerifier, signInWithPhoneNumber, onAuthStateChanged, signOut } from "firebase/auth";
import { $, $$, toast, setLoading } from "../utils.js";

const COUNTRIES = [
  ["IN", "+91"], ["US", "+1"], ["GB", "+44"], ["CA", "+1"], ["AU", "+61"], ["BD", "+880"], ["NP", "+977"],
  ["LK", "+94"], ["PK", "+92"], ["AE", "+971"], ["SA", "+966"], ["SG", "+65"], ["MY", "+60"], ["ID", "+62"],
  ["PH", "+63"], ["JP", "+81"], ["KR", "+82"], ["CN", "+86"], ["DE", "+49"], ["FR", "+33"], ["IT", "+39"],
  ["ES", "+34"], ["BR", "+55"], ["MX", "+52"], ["ZA", "+27"], ["NG", "+234"], ["KE", "+254"], ["EG", "+20"],
  ["TR", "+90"], ["RU", "+7"],
];
const RESEND_SECONDS = 30;

let confirmationResult = null;
let recaptchaVerifier = null;
let countdownTimer = null;
let verifying = false;
let currentPhone = "";

const ERRORS = {
  "auth/invalid-phone-number": "That phone number looks invalid. Check the country code and digits.",
  "auth/missing-phone-number": "Enter your phone number first.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/quota-exceeded": "SMS quota exceeded for this project. Use a test phone number or try later.",
  "auth/captcha-check-failed": "reCAPTCHA verification failed. Refresh the page and try again.",
  "auth/invalid-app-credential": "reCAPTCHA / app verification failed. Refresh and try again.",
  "auth/network-request-failed": "Network error. Check your connection.",
  "auth/invalid-verification-code": "Incorrect code. Check the SMS and try again.",
  "auth/code-expired": "This code has expired. Request a new one.",
  "auth/session-expired": "This code has expired. Request a new one.",
  "auth/operation-not-allowed": "Phone sign-in is not enabled. Enable it in Firebase Console → Authentication.",
  "auth/invalid-api-key": "Firebase is not configured. Add your keys to firebase-config.js.",
  "auth/api-key-not-valid": "Firebase is not configured. Add your keys to firebase-config.js.",
  "auth/unauthorized-domain": "This domain is not authorised. Add it under Authentication → Settings → Authorized domains.",
  "auth/user-disabled": "This account has been disabled.",
};
const friendly = (err) => ERRORS[err?.code] || err?.message || "Verification failed. Please try again.";

/** Builds a fresh invisible reCAPTCHA verifier (needed for every SMS request / resend) */
function resetRecaptcha() {
  if (recaptchaVerifier) {
    try { recaptchaVerifier.clear(); } catch { /* already cleared */ }
    recaptchaVerifier = null;
  }
  $("#recaptcha-holder").innerHTML = '<div id="recaptcha-container"></div>';
  recaptchaVerifier = new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
}

function showStep(step) {
  $("#phone-step").hidden = step !== "phone";
  $("#otp-step").hidden = step !== "otp";
}

function startCountdown() {
  const btn = $("#resend-btn");
  let left = RESEND_SECONDS;
  clearInterval(countdownTimer);
  btn.disabled = true;
  btn.textContent = `Resend code in ${left}s`;
  countdownTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(countdownTimer);
      btn.disabled = false;
      btn.textContent = "Resend code";
    } else btn.textContent = `Resend code in ${left}s`;
  }, 1000);
}

const getCode = () => $$(".otp-box").map((b) => b.value).join("");
const clearCode = () => { $$(".otp-box").forEach((b) => (b.value = "")); $$(".otp-box")[0].focus(); };

function buildPhone() {
  const raw = $("#phone-input").value.trim();
  if (raw.startsWith("+")) {
    const digits = "+" + raw.replace(/\D/g, "");
    return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
  }
  const national = raw.replace(/\D/g, "").replace(/^0+/, "");
  const full = $("#country-select").value + national;
  return /^\+[1-9]\d{7,14}$/.test(full) ? full : null;
}

async function sendOtp(btn) {
  const phone = buildPhone();
  if (!phone) return toast("Enter a valid phone number (6–14 digits).", "error");
  setLoading(btn, true);
  try {
    resetRecaptcha();
    confirmationResult = await signInWithPhoneNumber(auth, phone, recaptchaVerifier);
    currentPhone = phone;
    $("#otp-phone-label").textContent = phone;
    showStep("otp");
    clearCode();
    startCountdown();
    toast("Verification code sent", "success");
  } catch (err) {
    console.error("sendOtp", err);
    toast(friendly(err), "error", 6000);
    resetRecaptcha();
  } finally {
    setLoading(btn, false);
  }
}

async function verifyOtp() {
  if (verifying || !confirmationResult) return;
  const code = getCode();
  if (code.length !== 6) return toast("Enter the 6-digit code.", "error");
  const btn = $("#verify-btn");
  verifying = true;
  setLoading(btn, true);
  try {
    await confirmationResult.confirm(code); // onAuthStateChanged takes over from here
    toast("Phone number verified", "success");
  } catch (err) {
    console.error("verifyOtp", err);
    toast(friendly(err), "error", 5000);
    $("#otp-step").classList.add("shake");
    setTimeout(() => $("#otp-step").classList.remove("shake"), 450);
    if (err?.code === "auth/code-expired" || err?.code === "auth/session-expired") {
      confirmationResult = null;
      clearInterval(countdownTimer);
      const r = $("#resend-btn");
      r.disabled = false;
      r.textContent = "Resend code";
    }
    clearCode();
  } finally {
    verifying = false;
    setLoading(btn, false);
  }
}

export function resetAuthUI() {
  clearInterval(countdownTimer);
  confirmationResult = null;
  currentPhone = "";
  $("#phone-input").value = "";
  $$(".otp-box").forEach((b) => (b.value = ""));
  showStep("phone");
  setLoading($("#send-otp-btn"), false);
  setLoading($("#verify-btn"), false);
}

export const logout = () => signOut(auth);

export function initAuth({ onSignedIn, onSignedOut }) {
  $("#country-select").innerHTML = COUNTRIES.map(([c, d]) => `<option value="${d}">${c} ${d}</option>`).join("");
  $("#country-select").value = "+91";

  $("#phone-form").addEventListener("submit", (e) => { e.preventDefault(); sendOtp($("#send-otp-btn")); });
  $("#otp-form").addEventListener("submit", (e) => { e.preventDefault(); verifyOtp(); });

  $("#resend-btn").addEventListener("click", async () => {
    if (!currentPhone) return;
    const btn = $("#resend-btn");
    btn.disabled = true;
    try {
      resetRecaptcha();
      confirmationResult = await signInWithPhoneNumber(auth, currentPhone, recaptchaVerifier);
      clearCode();
      startCountdown();
      toast("New code sent", "success");
    } catch (err) {
      console.error("resend", err);
      toast(friendly(err), "error", 6000);
      btn.disabled = false;
    }
  });
  $("#change-number").addEventListener("click", () => {
    clearInterval(countdownTimer);
    confirmationResult = null;
    showStep("phone");
    $("#phone-input").focus();
  });

  // OTP boxes: auto-advance, backspace, arrows, paste
  const boxes = $$(".otp-box");
  boxes.forEach((box, i) => {
    box.addEventListener("input", () => {
      box.value = box.value.replace(/\D/g, "").slice(-1);
      if (box.value && i < boxes.length - 1) boxes[i + 1].focus();
      if (getCode().length === 6) verifyOtp();
    });
    box.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !box.value && i > 0) { boxes[i - 1].value = ""; boxes[i - 1].focus(); }
      if (e.key === "ArrowLeft" && i > 0) boxes[i - 1].focus();
      if (e.key === "ArrowRight" && i < boxes.length - 1) boxes[i + 1].focus();
    });
    box.addEventListener("paste", (e) => {
      e.preventDefault();
      const digits = (e.clipboardData.getData("text") || "").replace(/\D/g, "").slice(0, 6);
      digits.split("").forEach((d, j) => (boxes[j].value = d));
      boxes[Math.min(digits.length, 5)].focus();
      if (digits.length === 6) verifyOtp();
    });
    box.addEventListener("focus", () => box.select());
  });

  onAuthStateChanged(auth, (user) => (user ? onSignedIn(user) : onSignedOut()));
}

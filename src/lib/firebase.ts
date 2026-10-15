import { initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";
import { initializeAppCheck, ReCaptchaV3Provider } from "firebase/app-check";
import { firebaseConfig } from "./config";

// Guard: if tenant has not configured Firebase yet, do NOT silently
// connect to some default project. Throw a clear, loud error instead.
if (!firebaseConfig.projectId || !firebaseConfig.apiKey) {
  // eslint-disable-next-line no-console
  console.error(
    "[Firebase] Missing configuration. Set VITE_FIREBASE_* in .env " +
      "or fill src/lib/tenantConfig.ts before running the app.",
  );
  throw new Error(
    "Firebase is not configured for this tenant. " +
      "Set VITE_FIREBASE_* env vars or edit src/lib/tenantConfig.ts.",
  );
}

const app: FirebaseApp = initializeApp(firebaseConfig);

// App Check (reCAPTCHA v3 — free tier) proves requests come from this site,
// not a script holding the public API key. Off until VITE_RECAPTCHA_V3_SITE_KEY
// is set; turn on "Enforce" in Firebase Console only after this ships.
const appCheckSiteKey = import.meta.env.VITE_RECAPTCHA_V3_SITE_KEY;
if (appCheckSiteKey && typeof window !== "undefined") {
  try {
    initializeAppCheck(app, { provider: new ReCaptchaV3Provider(appCheckSiteKey), isTokenAutoRefreshEnabled: true });
  } catch (err) { console.warn("[AppCheck] init failed", err); }
}
export const auth: Auth = getAuth(app);
export const db: Firestore = getFirestore(app);
export default app;


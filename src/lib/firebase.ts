import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const storage = getStorage(app);

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined' && firebaseConfig.firestoreDatabaseId) {
  void testConnection();
}

export async function getFreshFirebaseIdToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    if (typeof auth.authStateReady === 'function') {
      await Promise.race([
        auth.authStateReady(),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
    }
    if (!auth.currentUser) return null;
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
}

export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.addScope('openid');
googleAuthProvider.addScope('email');
googleAuthProvider.addScope('profile');
googleAuthProvider.addScope('https://www.googleapis.com/auth/drive.readonly');
googleAuthProvider.addScope('https://www.googleapis.com/auth/spreadsheets');
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

let cachedGoogleAccessToken: string | null = null;
let isSigningIn = false;

export const initFirebaseAuthListener = (
  onUserPresent?: (user: User, idToken: string) => void,
  onUserAbsent?: () => void
) => {
  return onAuthStateChanged(auth, async (user) => {
    if (user && !isSigningIn) {
      try {
        const idToken = await user.getIdToken();
        if (onUserPresent) onUserPresent(user, idToken);
      } catch {
        if (onUserAbsent) onUserAbsent();
      }
    } else if (!user) {
      cachedGoogleAccessToken = null;
      if (onUserAbsent) onUserAbsent();
    }
  });
};

export const signInWithGoogle = async (): Promise<{
  user: User;
  idToken: string;
  googleAccessToken: string | null;
}> => {
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, googleAuthProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const idToken = await result.user.getIdToken();
    cachedGoogleAccessToken = credential?.accessToken ?? null;
    return {
      user: result.user,
      idToken,
      googleAccessToken: cachedGoogleAccessToken,
    };
  } finally {
    isSigningIn = false;
  }
};

export const getGoogleAccessToken = () => cachedGoogleAccessToken;

export const clearGoogleAccessToken = () => {
  cachedGoogleAccessToken = null;
};

export const firebaseSignOut = async () => {
  cachedGoogleAccessToken = null;
  await auth.signOut();
};

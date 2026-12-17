import firebaseAppletConfig from '../../../firebase-applet-config.json' with { type: 'json' };

interface FirebaseAppletConfigShape {
  projectId?: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  authDomain?: string;
  apiKey?: string;
  appId?: string;
}

const raw = firebaseAppletConfig as FirebaseAppletConfigShape;

const projectId = (raw.projectId || '').trim();
const firestoreDatabaseId = (raw.firestoreDatabaseId || '').trim();
const storageBucket = (raw.storageBucket || '').trim();

const isPlaceholder =
  !projectId ||
  projectId === 'remixed-project-id' ||
  !firestoreDatabaseId ||
  firestoreDatabaseId === 'remixed-firestore-database-id';

export const FIREBASE_CONFIG = {
  projectId,
  firestoreDatabaseId,
  storageBucket,
  authDomain: (raw.authDomain || '').trim(),
  isConfigured: !isPlaceholder,
  bootstrappedAdminEmail: 'aritrapatra7278@gmail.com',
} as const;

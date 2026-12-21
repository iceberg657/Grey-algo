import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import { getMessaging, isSupported, type Messaging } from 'firebase/messaging';
import firebaseConfig from './firebase-applet-config.json';

const { firestoreDatabaseId, ...config } = firebaseConfig;
const app = initializeApp(config);

// Initialize Firestore using the standard recommended method
export const db = getFirestore(app, firestoreDatabaseId && firestoreDatabaseId !== '(default)' ? firestoreDatabaseId : undefined);
export const auth = getAuth(app);

export let messaging: Messaging | null = null;
let messagingInitPromise: Promise<Messaging | null> | null = null;

export async function getMessagingSafe(): Promise<Messaging | null> {
  if (messaging) return messaging;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return null;
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    return null;
  }
  if (!messagingInitPromise) {
    messagingInitPromise = (async () => {
      try {
        const supported = await isSupported();
        if (!supported) {
          return null;
        }
        messaging = getMessaging(app);
        return messaging;
      } catch (error) {
        console.warn('Firebase Messaging is not supported or permitted in this environment:', error);
        return null;
      }
    })();
  }
  return messagingInitPromise;
}

// Test connection to Firestore
async function testConnection() {
  try {
    // Attempt to fetch a non-existent document to test connectivity
    await getDocFromServer(doc(db, 'test', 'connection'));
    console.log('Firestore connection test successful');
  } catch (error: any) {
    if (error?.code === 'permission-denied' || (error instanceof Error && error.message.includes('Missing or insufficient permissions'))) {
      // Getting a permission denied error means we successfully connected to Firestore
      console.log('Firestore connection test successful (verified via rules rejection)');
    } else if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firestore connection test failed:', error);
      console.error("Please check your Firebase configuration. The client is offline, which typically indicates an incorrect Firestore configuration.");
    } else {
      console.error('Firestore connection test failed:', error);
    }
  }
}

testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

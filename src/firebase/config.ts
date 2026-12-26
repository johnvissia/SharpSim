const DEFAULT_AUTH_DOMAIN = 'studio-5044041186-4b498.firebaseapp.com';
const PRODUCTION_AUTH_DOMAIN = 'statloq.com';

function resolveAuthDomain(): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === PRODUCTION_AUTH_DOMAIN || host === `www.${PRODUCTION_AUTH_DOMAIN}`) {
      return PRODUCTION_AUTH_DOMAIN;
    }
    return DEFAULT_AUTH_DOMAIN;
  }
  return process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV === 'production'
    ? PRODUCTION_AUTH_DOMAIN
    : process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || DEFAULT_AUTH_DOMAIN;
}

export const firebaseConfig = {
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'studio-5044041186-4b498',
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || '1:365081318189:web:7ee8c5b2464492ffb5f9a4',
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || 'AIzaSyCsZFIQYt7yAUpRKM1-KZB0dg36_0WBSQE',
  authDomain: resolveAuthDomain(),
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID || '',
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '365081318189',
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || 'studio-5044041186-4b498.appspot.com',
};

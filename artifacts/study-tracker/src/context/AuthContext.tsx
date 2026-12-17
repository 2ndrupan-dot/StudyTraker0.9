import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  updateProfile as firebaseUpdateProfile,
  updatePassword,
  sendPasswordResetEmail,
  signInWithRedirect,
  setPersistence,
  browserLocalPersistence,
  EmailAuthProvider,
  reauthenticateWithCredential,
  GoogleAuthProvider,
  signInWithCredential,
  type User as FirebaseUser,
} from 'firebase/auth';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { deleteField, doc, getDoc, getDocFromServer, onSnapshot } from 'firebase/firestore';
import { setDoc, setDocQuietly, trackSave } from '@/lib/saveStatus';
import { auth, db, googleProvider } from '@/lib/firebase';
import { toast } from 'sonner';

const SUPER_ADMIN_EMAILS: string[] = (
  import.meta.env.VITE_ADMIN_EMAILS ||
  '2ndrupan@gmail.com,rupan7816@gmail.com,pinakroy010@gmail.com'
)
  .split(',')
  .map((e: string) => e.trim().toLowerCase())
  .filter(Boolean);

const DEVICE_ID_KEY = '@study_device_id';
const SESSION_ID_PREFIX = '@study_session_id_';

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `dev_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
  }
}

function createSessionId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `sess_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

function getStoredSessionId(uid: string): string {
  try {
    return localStorage.getItem(SESSION_ID_PREFIX + uid) || '';
  } catch {
    return '';
  }
}

function setStoredSessionId(uid: string, sessionId: string) {
  try {
    localStorage.setItem(SESSION_ID_PREFIX + uid, sessionId);
  } catch { /* ignore */ }
}

function clearStoredSessionId(uid: string) {
  try {
    localStorage.removeItem(SESSION_ID_PREFIX + uid);
  } catch { /* ignore */ }
}

function getDeviceLabel(): string {
  if (Capacitor.isNativePlatform()) return 'Android App';
  if (typeof navigator !== 'undefined' && /Mobi|Android/i.test(navigator.userAgent)) {
    return 'Mobile Browser';
  }
  return 'Web Browser';
}

async function checkIsAdminEmail(rawEmail: string): Promise<boolean> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return false;
  if (SUPER_ADMIN_EMAILS.includes(email)) return true;
  try {
    const ref = doc(db, 'adminConfig', 'adminList');
    let snap;
    try {
      snap = await getDocFromServer(ref);
    } catch {
      snap = await getDoc(ref);
    }
    if (!snap.exists()) return false;
    const data = snap.data();
    const now = Date.now();
    const admins = Array.isArray(data?.admins) ? data.admins : [];
    return admins.some((r: any) => {
      const rEmail = String(r?.email || '').trim().toLowerCase();
      const notExpired = !r?.expiresAt || Number(r.expiresAt) > now;
      return rEmail === email && notExpired;
    });
  } catch {
    return false;
  }
}

export interface SessionConflictInfo {
  uid: string;
  email: string;
  otherDeviceLabel: string;
}

export interface AppUser {
  id: string;
  name: string;
  email: string;
  photoURL?: string;
}

interface AuthContextType {
  user: AppUser | null;
  loading: boolean;
  sessionConflict: SessionConflictInfo | null;
  resolvingConflict: boolean;
  resolveSessionConflictTakeover: () => Promise<void>;
  cancelSessionConflict: () => Promise<void>;
  login: (email: string, pass: string) => Promise<void>;
  register: (name: string, email: string, pass: string) => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (name: string, currentPass: string, newPass?: string) => Promise<void>;
  updateProfilePhoto: (file: File) => Promise<void>;
  deleteProfilePhoto: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  error: string;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Compress image to base64 using canvas (~8-15KB for fast Firestore sync)
async function compressImageToBase64(file: File): Promise<string> {
  const SIZE = 192; // px — crisp for avatars, 2-3x smaller payload for Firestore
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not supported');

  // Fast path: createImageBitmap decodes & downscales off the main thread without FileReader base64 overhead
  if (typeof createImageBitmap === 'function') {
    try {
      const probe = await createImageBitmap(file);
      const ratio = Math.max(SIZE / probe.width, SIZE / probe.height);
      const w = probe.width * ratio;
      const h = probe.height * ratio;
      ctx.drawImage(probe, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
      probe.close?.();
      return canvas.toDataURL('image/jpeg', 0.72);
    } catch {
      // Fall back to ObjectURL + Image below (e.g., unsupported format / browser quirk)
    }
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const ratio = Math.max(SIZE / img.width, SIZE / img.height);
        const w = img.width * ratio;
        const h = img.height * ratio;
        ctx.drawImage(img, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = err => {
      URL.revokeObjectURL(objectUrl);
      reject(err);
    };
    img.src = objectUrl;
  });
}

// Load custom photo from Firestore profile doc
const PHOTO_CACHE_PREFIX = '@study_profile_photo_';
const PHOTO_DELETED_SENTINEL = '__NONE__';

function getCachedPhotoState(uid: string): { photo?: string; deleted: boolean } {
  try {
    const val = localStorage.getItem(PHOTO_CACHE_PREFIX + uid);
    if (val === PHOTO_DELETED_SENTINEL) return { photo: undefined, deleted: true };
    return { photo: val || undefined, deleted: false };
  } catch {
    return { photo: undefined, deleted: false };
  }
}

function setCachedPhoto(uid: string, photo: string) {
  try {
    localStorage.setItem(PHOTO_CACHE_PREFIX + uid, photo);
  } catch {}
}

function markCachedPhotoDeleted(uid: string) {
  try {
    localStorage.setItem(PHOTO_CACHE_PREFIX + uid, PHOTO_DELETED_SENTINEL);
  } catch {}
}

function clearCachedPhoto(uid: string) {
  try {
    localStorage.removeItem(PHOTO_CACHE_PREFIX + uid);
  } catch {}
}

async function loadPhotoFromFirestore(uid: string): Promise<{ photo?: string; deleted?: boolean }> {
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'profile', 'main'));
    if (snap.exists()) {
      const data = snap.data();
      if (data.photoDeleted === true) return { photo: undefined, deleted: true };
      return { photo: (data.photoBase64 as string | undefined) || undefined, deleted: false };
    }
  } catch { /* Firestore not enabled yet, ignore */ }
  return {};
}

function mapFirebaseUser(fbUser: FirebaseUser): AppUser {
  const cached = getCachedPhotoState(fbUser.uid);
  return {
    id: fbUser.uid,
    name: fbUser.displayName || fbUser.email?.split('@')[0] || 'User',
    email: (fbUser.email || '').trim().toLowerCase(),
    photoURL: cached.deleted ? undefined : (cached.photo || fbUser.photoURL || undefined),
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sessionConflict, setSessionConflict] = useState<SessionConflictInfo | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [fbAuthUser, setFbAuthUser] = useState<{ fbUser: FirebaseUser | null; ready: boolean }>({
    fbUser: null,
    ready: false,
  });
  const pendingFbUserRef = useRef<FirebaseUser | null>(null);
  const isCurrentUserAdminRef = useRef(false);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let active = true;

    const startAuth = async () => {
      try {
        await setPersistence(auth, browserLocalPersistence);
      } catch (persistenceError) {
        console.warn('[auth] local persistence unavailable; using session auth', persistenceError);
      }

      if (!active) return;
      unsubscribe = onAuthStateChanged(auth, fbUser => {
        // Keep this callback synchronous; session verification runs in its own effect.
        setFbAuthUser({ fbUser, ready: true });
      });
    };

    startAuth().catch(authError => {
      console.error('[auth] failed to initialise Firebase Auth', authError);
      if (active) {
        setUser(null);
        setLoading(false);
        setError('loginError');
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  // Verify single-device active session for non-admin users before granting access.
  useEffect(() => {
    if (!fbAuthUser.ready) return;
    const fbUser = fbAuthUser.fbUser;
    if (!fbUser) {
      pendingFbUserRef.current = null;
      isCurrentUserAdminRef.current = false;
      setSessionConflict(null);
      setUser(null);
      setLoading(false);
      return;
    }

    let active = true;
    const verifySession = async () => {
      try {
        const isAdmin = await checkIsAdminEmail(fbUser.email || '');
        if (!active) return;
        isCurrentUserAdminRef.current = isAdmin;

        if (isAdmin) {
          pendingFbUserRef.current = null;
          setSessionConflict(null);
          setUser(prev => {
            const next = mapFirebaseUser(fbUser);
            if (prev && prev.id === next.id && prev.name === next.name && prev.email === next.email && prev.photoURL === next.photoURL) {
              return prev;
            }
            return next;
          });
          setLoading(false);
          return;
        }

        const localDeviceId = getOrCreateDeviceId();
        const sessionRef = doc(db, 'users', fbUser.uid, 'session', 'active');
        let snap;
        try {
          snap = await getDocFromServer(sessionRef);
        } catch {
          snap = await getDoc(sessionRef);
        }
        if (!active) return;

        const data = snap.exists() ? snap.data() : null;
        const remoteSessionId = typeof data?.activeSessionId === 'string' ? data.activeSessionId : '';
        const remoteDeviceId = typeof data?.deviceId === 'string' ? data.deviceId : '';
        const localSessionId = getStoredSessionId(fbUser.uid);

        const hasOtherActiveDevice =
          !!remoteSessionId &&
          !!remoteDeviceId &&
          remoteDeviceId !== localDeviceId;

        if (hasOtherActiveDevice) {
          // Another device is logged in — hold user=null and show conflict popup.
          pendingFbUserRef.current = fbUser;
          setUser(null);
          setSessionConflict({
            uid: fbUser.uid,
            email: (fbUser.email || '').trim().toLowerCase(),
            otherDeviceLabel: typeof data?.deviceLabel === 'string' && data.deviceLabel ? data.deviceLabel : 'Another device',
          });
          setLoading(false);
          return;
        }

        // Same device or no active session — claim/reuse session for this device.
        const sessionIdToUse =
          remoteDeviceId === localDeviceId && remoteSessionId
            ? remoteSessionId
            : localSessionId || createSessionId();

        setStoredSessionId(fbUser.uid, sessionIdToUse);
        if (!remoteSessionId || remoteDeviceId !== localDeviceId || remoteSessionId !== sessionIdToUse) {
          await setDocQuietly(sessionRef, {
            activeSessionId: sessionIdToUse,
            deviceId: localDeviceId,
            deviceLabel: getDeviceLabel(),
            updatedAt: Date.now(),
          });
        }

        if (!active) return;
        pendingFbUserRef.current = null;
        setSessionConflict(null);
        setUser(prev => {
          const next = mapFirebaseUser(fbUser);
          if (prev && prev.id === next.id && prev.name === next.name && prev.email === next.email && prev.photoURL === next.photoURL) {
            return prev;
          }
          return next;
        });
        setLoading(false);
      } catch (err) {
        console.warn('[auth] session check failed:', err);
        if (!active) return;
        setUser(mapFirebaseUser(fbUser));
        setLoading(false);
      }
    };

    void verifySession();
    return () => { active = false; };
  }, [fbAuthUser]);

  // Real-time listener: if another device takes over the session, log out immediately.
  useEffect(() => {
    if (!user || isCurrentUserAdminRef.current) return;
    const sessionRef = doc(db, 'users', user.id, 'session', 'active');
    const localDeviceId = getOrCreateDeviceId();

    const unsub = onSnapshot(sessionRef, snap => {
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;
      const data = snap.data();
      const remoteSessionId = typeof data?.activeSessionId === 'string' ? data.activeSessionId : '';
      const remoteDeviceId = typeof data?.deviceId === 'string' ? data.deviceId : '';
      const localSessionId = getStoredSessionId(user.id);

      if (
        remoteSessionId &&
        remoteDeviceId &&
        remoteDeviceId !== localDeviceId &&
        remoteSessionId !== localSessionId
      ) {
        clearStoredSessionId(user.id);
        setUser(null);
        if (Capacitor.isNativePlatform()) {
          FirebaseAuthentication.signOut().catch(() => {});
        }
        signOut(auth).catch(() => {});
        toast.error('Logged out: your account was signed in on another device.');
      }
    }, () => {});

    return () => unsub();
  }, [user?.id]);

  // A profile photo is optional metadata. Load it after auth has settled so a
  // Firestore outage/assertion can never turn a successful login into a failed
  // auth transition.
  useEffect(() => {
    if (!user) return;
    let active = true;
    loadPhotoFromFirestore(user.id).then(({ photo, deleted }) => {
      if (!active) return;
      if (deleted) {
        markCachedPhotoDeleted(user.id);
        setUser(prev => {
          if (!prev || prev.id !== user.id || prev.photoURL === undefined) return prev;
          return { ...prev, photoURL: undefined };
        });
        return;
      }
      if (!photo) return;
      setCachedPhoto(user.id, photo);
      setUser(prev => {
        if (!prev || prev.id !== user.id || prev.photoURL === photo) return prev;
        return { ...prev, photoURL: photo };
      });
    });
    return () => { active = false; };
  }, [user?.id]);

  const clearError = () => setError('');

  const login = async (email: string, pass: string) => {
    setError('');
    try {
      await signInWithEmailAndPassword(auth, email.trim(), pass);
    } catch (e: any) {
      const code = e.code || '';
      if (code === 'auth/user-not-found' || code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setError('loginFailed');
      } else if (code === 'auth/too-many-requests') {
        setError('tooManyRequests');
      } else {
        setError('loginError');
      }
      throw e;
    }
  };

  const register = async (name: string, email: string, pass: string) => {
    setError('');
    try {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), pass);
      // Creating the Firebase account is the important operation. A profile
      // update can fail independently on a flaky mobile connection; do not
      // report registration as failed after the account was already created.
      try {
        await firebaseUpdateProfile(cred.user, { displayName: name });
      } catch (profileError) {
        console.warn('[auth] account created but display-name update failed', profileError);
      }
      setFbAuthUser({ fbUser: cred.user, ready: true });
    } catch (e: any) {
      const code = e.code || '';
      if (code === 'auth/email-already-in-use') {
        setError('emailTaken');
      } else if (code === 'auth/weak-password') {
        setError('weakPassword');
      } else {
        setError('registerError');
      }
      throw e;
    }
  };

  const signInWithGoogle = async () => {
    setError('');
    if (Capacitor.isNativePlatform()) {
      const isUserCancellation = (err: any) => {
        const msg = String(err?.message || '').toLowerCase();
        const code = String(err?.code || '').toLowerCase();
        return msg.includes('cancel') || code.includes('cancel') || code === '12501';
      };

      try {
        let result;
        try {
          result = await FirebaseAuthentication.signInWithGoogle({
            skipNativeAuth: true,
            useCredentialManager: true,
          });
        } catch (credErr: any) {
          if (isUserCancellation(credErr)) {
            throw credErr;
          }
          // Fall back to GoogleSignInClient when Credential Manager isn't
          // available/configured on older or custom Android ROMs.
          result = await FirebaseAuthentication.signInWithGoogle({
            skipNativeAuth: true,
            useCredentialManager: false,
          });
        }

        const idToken = result?.credential?.idToken;
        if (!idToken) {
          throw new Error('Missing Google ID token');
        }
        const credential = GoogleAuthProvider.credential(idToken);
        await signInWithCredential(auth, credential);
        return;
      } catch (e: any) {
        if (!isUserCancellation(e)) {
          setError('googleSignInFailed');
        }
        throw e;
      }
    }

    try {
      await signInWithPopup(auth, googleProvider);
    } catch (e: any) {
      const code = e.code || '';
      // Popup windows are frequently blocked on Android WebView/in-app
      // browsers. Redirect is the reliable fallback and returns through the
      // same onAuthStateChanged path when the app is opened again.
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        await signInWithRedirect(auth, googleProvider);
        return;
      }
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setError('googleSignInFailed');
      }
      throw e;
    }
  };

  const resetPassword = async (email: string) => {
    setError('');
    try {
      await sendPasswordResetEmail(auth, email);
    } catch (e: any) {
      setError('resetPasswordFailed');
      throw e;
    }
  };

  const resolveSessionConflictTakeover = async () => {
    const fbUser = pendingFbUserRef.current;
    if (!fbUser) {
      setSessionConflict(null);
      return;
    }
    setResolvingConflict(true);
    try {
      const localDeviceId = getOrCreateDeviceId();
      const newSessionId = createSessionId();
      await setDocQuietly(doc(db, 'users', fbUser.uid, 'session', 'active'), {
        activeSessionId: newSessionId,
        deviceId: localDeviceId,
        deviceLabel: getDeviceLabel(),
        updatedAt: Date.now(),
      });
      setStoredSessionId(fbUser.uid, newSessionId);
      pendingFbUserRef.current = null;
      setSessionConflict(null);
      setUser(mapFirebaseUser(fbUser));
    } finally {
      setResolvingConflict(false);
    }
  };

  const cancelSessionConflict = async () => {
    const uid = sessionConflict?.uid || pendingFbUserRef.current?.uid;
    pendingFbUserRef.current = null;
    setSessionConflict(null);
    if (uid) clearStoredSessionId(uid);
    if (Capacitor.isNativePlatform()) {
      await FirebaseAuthentication.signOut().catch(() => {});
    }
    await signOut(auth).catch(() => {});
    setUser(null);
  };

  const logout = async () => {
    const currentUid = user?.id || auth.currentUser?.uid;
    if (currentUid && !isCurrentUserAdminRef.current) {
      try {
        const localSessionId = getStoredSessionId(currentUid);
        const sessionRef = doc(db, 'users', currentUid, 'session', 'active');
        const snap = await getDoc(sessionRef);
        const remoteSessionId = snap.exists() ? snap.data()?.activeSessionId : '';
        if (!remoteSessionId || remoteSessionId === localSessionId) {
          await setDocQuietly(sessionRef, {
            activeSessionId: '',
            deviceId: '',
            updatedAt: Date.now(),
          });
        }
      } catch { /* best-effort */ }
      clearStoredSessionId(currentUid);
    }
    if (Capacitor.isNativePlatform()) {
      await FirebaseAuthentication.signOut().catch(() => {});
    }
    await signOut(auth);
    setUser(null);
  };

  const updateProfile = async (name: string, currentPass: string, newPass?: string) => {
    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.email) return;
    await trackSave('Profile', async () => {
      const cred = EmailAuthProvider.credential(fbUser.email!, currentPass);
      await reauthenticateWithCredential(fbUser, cred);
      await firebaseUpdateProfile(fbUser, { displayName: name });
      if (newPass) await updatePassword(fbUser, newPass);
      setUser(prev => prev ? { ...prev, name } : prev);
    }, `profile:${fbUser.uid}`);
  };

  const updateProfilePhoto = async (file: File) => {
    const fbUser = auth.currentUser;
    if (!fbUser) throw new Error('Not authenticated');

    const prevCached = getCachedPhotoState(fbUser.uid);
    const prevPhoto = user?.photoURL;

    // Fast client-side compress (~8-15KB), show immediately in UI, and await
    // tracked Firestore setDoc so Syncing... -> Saved reflects real server save.
    const base64 = await compressImageToBase64(file);
    setCachedPhoto(fbUser.uid, base64);
    setUser(prev => prev ? { ...prev, photoURL: base64 } : prev);

    try {
      await setDoc(
        doc(db, 'users', fbUser.uid, 'profile', 'main'),
        { photoBase64: base64, photoDeleted: false },
        { merge: true }
      );
    } catch (err) {
      if (prevCached.deleted) {
        markCachedPhotoDeleted(fbUser.uid);
      } else if (prevCached.photo) {
        setCachedPhoto(fbUser.uid, prevCached.photo);
      } else {
        clearCachedPhoto(fbUser.uid);
      }
      setUser(prev => prev ? { ...prev, photoURL: prevPhoto } : prev);
      throw err;
    }
  };

  const deleteProfilePhoto = async () => {
    const fbUser = auth.currentUser;
    if (!fbUser) throw new Error('Not authenticated');

    const prevCached = getCachedPhotoState(fbUser.uid);
    const prevPhoto = user?.photoURL;

    markCachedPhotoDeleted(fbUser.uid);
    setUser(prev => prev ? { ...prev, photoURL: undefined } : prev);

    try {
      await setDoc(
        doc(db, 'users', fbUser.uid, 'profile', 'main'),
        { photoBase64: deleteField(), photoDeleted: true },
        { merge: true }
      );
      firebaseUpdateProfile(fbUser, { photoURL: '' }).catch(() => {});
    } catch (err) {
      if (prevCached.deleted) {
        markCachedPhotoDeleted(fbUser.uid);
      } else if (prevCached.photo) {
        setCachedPhoto(fbUser.uid, prevCached.photo);
      } else {
        clearCachedPhoto(fbUser.uid);
      }
      setUser(prev => prev ? { ...prev, photoURL: prevPhoto } : prev);
      throw err;
    }
  };

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      sessionConflict,
      resolvingConflict,
      resolveSessionConflictTakeover,
      cancelSessionConflict,
      login,
      register,
      logout,
      updateProfile,
      updateProfilePhoto,
      deleteProfilePhoto,
      signInWithGoogle,
      resetPassword,
      error,
      clearError,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}

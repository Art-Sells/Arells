'use client';

import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';
import { usePathname } from 'next/navigation';

interface UserContextType {
  sessionId: string;
  setSessionId: (value: string) => void;
  resetSessionId: () => string;
  sessionReady: boolean;

  email: string;
  shareId: string;
  isSignedIn: boolean;
  signOut: () => Promise<boolean>;
  authSessionLoading: boolean;
  /** Re-read the auth cookie into `email` (e.g. immediately after login). */
  refreshAuthSession: () => Promise<void>;
}

const UserContext = createContext<UserContextType | undefined>(undefined);
const SESSION_KEY = 'arells_session_id';

const fetchOpts: RequestInit = { credentials: 'include' };

const generateSessionId = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

export const UserProvider = ({ children }: { children: ReactNode }) => {
  const [sessionId, setSessionIdState] = useState<string>('');
  const [sessionReady, setSessionReady] = useState<boolean>(false);

  const [email, setEmailState] = useState<string>('');
  const [shareId, setShareIdState] = useState<string>('');
  const [authSessionLoading, setAuthSessionLoading] = useState<boolean>(true);

  const setSessionId = useCallback((value: string) => {
    setSessionIdState(value);
    if (typeof window !== 'undefined') {
      if (value) {
        window.localStorage.setItem(SESSION_KEY, value);
      } else {
        window.localStorage.removeItem(SESSION_KEY);
      }
    }
  }, []);

  const resetSessionId = useCallback(() => {
    const next = generateSessionId();
    setSessionId(next);
    return next;
  }, [setSessionId]);

  const signOut = useCallback(async () => {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store', ...fetchOpts });
      if (!response.ok || (await response.json()).ok !== true) return false;
    } catch {
      return false;
    }
    setEmailState('');
    setShareIdState('');
    return true;
  }, []);

  const isSignedIn = Boolean(email);
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stored = window.localStorage.getItem(SESSION_KEY);
    if (stored) {
      setSessionIdState(stored);
    } else {
      const next = generateSessionId();
      setSessionId(next);
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key === SESSION_KEY) {
        setSessionIdState(event.newValue ?? '');
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [setSessionId]);

  const refreshAuthSession = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/session', {
        ...fetchOpts,
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      const next = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
      const nextShare =
        typeof data?.shareId === 'string' ? data.shareId.trim().toLowerCase() : '';
      setEmailState(next);
      setShareIdState(next ? nextShare : '');
    } catch {
      setEmailState('');
      setShareIdState('');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setAuthSessionLoading(true);
    (async () => {
      try {
        const res = await fetch('/api/auth/session', {
          ...fetchOpts,
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        const next = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
        const nextShare =
          typeof data?.shareId === 'string' ? data.shareId.trim().toLowerCase() : '';
        setEmailState(next);
        setShareIdState(next ? nextShare : '');
      } catch {
        if (!cancelled) {
          setEmailState('');
          setShareIdState('');
        }
      } finally {
        if (!cancelled) setAuthSessionLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  useEffect(() => {
    if (!sessionId) return;
    setSessionReady(true);
  }, [sessionId, pathname, isSignedIn]);

  return (
    <UserContext.Provider
      value={{
        sessionId,
        setSessionId,
        resetSessionId,
        sessionReady,

        email,
        shareId,
        isSignedIn,
        signOut,
        authSessionLoading,
        refreshAuthSession,
      }}
    >
      {children}
    </UserContext.Provider>
  );
};

export const useUser = () => {
  const context = useContext(UserContext);
  if (!context) {
    throw new Error('useUser must be used within a UserProvider');
  }
  return context;
};

'use client';

import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback, useMemo, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { sumPortfolioTotalsFromEntries } from '../lib/vavity/portfolioValuation';

interface UserContextType {
  sessionId: string;
  setSessionId: (value: string) => void;
  resetSessionId: () => string;
  sessionReady: boolean;

  email: string;
  /** Referral / share id for personalized asset URLs (`/bitcoin/{shareId}`). */
  shareId: string;
  isSignedIn: boolean;
  signOut: () => Promise<boolean>;
  authSessionLoading: boolean;
  /** Re-read the auth cookie into `email` (e.g. immediately after login). */
  refreshAuthSession: () => Promise<void>;

  emailInvestments: any[];
  emailTotals: { acVatop: number; acdVatop: number; acVact: number; acVactTaa: number };
  emailTotalsLiquid: { acVatop: number; acdVatop: number; acVact: number; acVactTaa: number };
  emailLoading: boolean;
  /** True after the first holdings fetch for the current signed-in email has finished. */
  emailInvestmentsReady: boolean;
  refreshEmailAggregator: (asset?: string) => Promise<any>;
  addEmailInvestments: (asset: string, newInvestments: any[]) => Promise<any>;
  saveEmailInvestments: (asset: string, investments: any[]) => Promise<any>;
  saveEmailInvestmentsForAsset: (asset: string, investmentsForAsset: any[]) => Promise<any>;

  hasEmailInvestmentsForAsset: (asset: string) => boolean;
  assetsPresentInEmail: string[];
  assetsMissingInEmail: string[];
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
  const [emailLoading, setEmailLoading] = useState<boolean>(false);
  const [emailInvestmentsReady, setEmailInvestmentsReady] = useState<boolean>(false);
  const [emailInvestments, setEmailInvestments] = useState<any[]>([]);
  const [emailTotals, setEmailTotals] = useState<{ acVatop: number; acdVatop: number; acVact: number; acVactTaa: number }>(
    { acVatop: 0, acdVatop: 0, acVact: 0, acVactTaa: 0 }
  );
  const [emailTotalsLiquid, setEmailTotalsLiquid] = useState<{
    acVatop: number;
    acdVatop: number;
    acVact: number;
    acVactTaa: number;
  }>({ acVatop: 0, acdVatop: 0, acVact: 0, acVactTaa: 0 });
  const emailBootstrapRef = useRef<string | null>(null);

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
    setEmailInvestments([]);
    setEmailInvestmentsReady(false);
    setEmailTotals({ acVatop: 0, acdVatop: 0, acVact: 0, acVactTaa: 0 });
    setEmailTotalsLiquid({ acVatop: 0, acdVatop: 0, acVact: 0, acVactTaa: 0 });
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

  const refreshEmailAggregator = useCallback(
    async (asset?: string) => {
      if (!email) return { investments: [], totals: { acVatop: 0, acVact: 0, acdVatop: 0, acVactTaa: 0 } };
      setEmailLoading(true);
      let signedOut = false;
      try {
        const params = new URLSearchParams({ email });
        if (asset) params.set('asset', asset);
        const res = await fetch(`/api/user/fetchUserVavityAggregator?${params.toString()}`, fetchOpts);
        if (res.status === 401) {
          signedOut = true;
          void fetch('/api/auth/logout', { method: 'POST', ...fetchOpts });
          setEmailState('');
          setEmailInvestments([]);
          setEmailInvestmentsReady(false);
          setEmailTotals({ acVatop: 0, acVact: 0, acdVatop: 0, acVactTaa: 0 });
          setEmailTotalsLiquid({ acVatop: 0, acVact: 0, acdVatop: 0, acVactTaa: 0 });
          return { investments: [], totals: { acVatop: 0, acVact: 0, acdVatop: 0, acVactTaa: 0 } };
        }
        if (res.status === 403) {
          return { investments: [], totals: { acVatop: 0, acVact: 0, acdVatop: 0, acVactTaa: 0 } };
        }
        const data = await res.json();
        if (!asset) {
          const investments = Array.isArray(data?.investments) ? data.investments : [];
          setEmailInvestments(investments);
          setEmailTotals(sumPortfolioTotalsFromEntries(investments, false));
          setEmailTotalsLiquid(sumPortfolioTotalsFromEntries(investments, true));
        }
        return data;
      } finally {
        setEmailLoading(false);
        if (!signedOut) setEmailInvestmentsReady(true);
      }
    },
    [email]
  );

  const addEmailInvestments = useCallback(
    async (asset: string, newInvestments: any[]) => {
      if (!email) throw new Error('Email is required');
      const res = await fetch('/api/user/addUserVavityAggregator', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, newInvestments, asset }),
        ...fetchOpts,
      });
      const data = await res.json();
      await refreshEmailAggregator();
      return data;
    },
    [email, refreshEmailAggregator]
  );

  const saveEmailInvestments = useCallback(
    async (asset: string, investments: any[]) => {
      if (!email) throw new Error('Email is required');
      const res = await fetch('/api/user/saveUserVavityAggregator', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, investments, asset }),
        ...fetchOpts,
      });
      const data = await res.json();
      await refreshEmailAggregator();
      return data;
    },
    [email, refreshEmailAggregator]
  );

  const saveEmailInvestmentsForAsset = useCallback(
    async (assetId: string, investmentsForAsset: any[]) => {
      const a = (assetId || '').toLowerCase();
      const merged = [
        ...emailInvestments.filter((inv) => ((inv?.asset || 'bitcoin') as string).toLowerCase() !== a),
        ...(Array.isArray(investmentsForAsset) ? investmentsForAsset.map((inv) => ({ ...inv, asset: a })) : []),
      ];
      return await saveEmailInvestments(a, merged);
    },
    [emailInvestments, saveEmailInvestments]
  );

  useEffect(() => {
    if (!email) {
      emailBootstrapRef.current = null;
      setEmailInvestmentsReady(false);
      return;
    }
    setEmailInvestmentsReady(false);
    refreshEmailAggregator();
  }, [email, refreshEmailAggregator]);

  useEffect(() => {
    if (!email) return;
    if (emailBootstrapRef.current === email) return;
    if (typeof window === 'undefined') return;
    emailBootstrapRef.current = email;
    (async () => {
      try {
        const res = await fetch(`/api/user/fetchUserVavityAggregator?email=${encodeURIComponent(email)}`, fetchOpts);
        const data = await res.json();
        const hasInvestments = Array.isArray(data?.investments) && data.investments.length > 0;
        const totals = data?.totals;
        const hasTotals =
          totals &&
          typeof totals.acVatop === 'number' &&
          typeof totals.acVact === 'number' &&
          typeof totals.acdVatop === 'number' &&
          typeof totals.acVactTaa === 'number';
        if (!hasInvestments && !hasTotals) {
          await fetch('/api/user/saveUserVavityAggregator', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, investments: [], asset: 'bitcoin' }),
            ...fetchOpts,
          });
        }
      } catch {
        // ignore bootstrap errors
      }
    })();
  }, [email]);

  const supportedAssets = useMemo(() => ['bitcoin'], []);

  const hasEmailInvestmentsForAsset = useCallback(
    (assetId: string) => {
      const a = (assetId || '').toLowerCase();
      return emailInvestments.some((inv) => (inv?.asset || 'bitcoin') === a);
    },
    [emailInvestments]
  );

  const assetsPresentInEmail = useMemo(() => {
    const set = new Set<string>();
    for (const inv of emailInvestments) {
      const a = ((inv?.asset || 'bitcoin') as string).toLowerCase();
      if (supportedAssets.includes(a)) set.add(a);
    }
    return supportedAssets.filter((a) => set.has(a));
  }, [emailInvestments, supportedAssets]);

  const assetsMissingInEmail = useMemo(
    () => supportedAssets.filter((a) => !assetsPresentInEmail.includes(a)),
    [supportedAssets, assetsPresentInEmail]
  );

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

        emailInvestments,
        emailTotals,
        emailTotalsLiquid,
        emailLoading,
        emailInvestmentsReady,
        refreshEmailAggregator,
        addEmailInvestments,
        saveEmailInvestments,
        saveEmailInvestmentsForAsset,
        hasEmailInvestmentsForAsset,
        assetsPresentInEmail,
        assetsMissingInEmail,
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

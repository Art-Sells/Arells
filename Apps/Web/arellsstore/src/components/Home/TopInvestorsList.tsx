'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { feedPercentMagnitude } from '../../lib/feedReturn';
import type { TopInvestorItem, TopInvestorsResponse } from '../../pages/api/top-investors';
import { ProfileIcon } from '../common/NavIcons';
import type { FeedAssetFilter } from './LiveAgentFeed';
import styles from './SignedInHome.module.css';

function InvestorAvatar({ item }: { item: TopInvestorItem }) {
  const [failed, setFailed] = useState(false);
  if (item.avatarUrl && !failed) {
    return (
      <Image
        src={item.avatarUrl}
        alt=""
        width={36}
        height={36}
        className={styles.investorAvatar}
        unoptimized
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className={styles.investorAvatarFallback} aria-hidden="true">
      <ProfileIcon size={22} />
    </span>
  );
}

function formatReturn(value: number) {
  if (value === 0) return '0%';
  const positive = value > 0;
  const amount = feedPercentMagnitude(value);
  return `${amount.startsWith('<') ? '' : positive ? '+' : '−'}${amount}`;
}

export default function TopInvestorsList({
  assetFilter,
  onLoadStateChange,
}: {
  assetFilter: FeedAssetFilter;
  onLoadStateChange?: (state: 'loading' | 'ready') => void;
}) {
  const [data, setData] = useState<TopInvestorsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [mountLoader, setMountLoader] = useState(true);
  const [mountLoaderFading, setMountLoaderFading] = useState(false);
  const [listFadedIn, setListFadedIn] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const loadStateRef = useRef(onLoadStateChange);
  loadStateRef.current = onLoadStateChange;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    loadStateRef.current?.('loading');
    void fetch('/api/top-investors', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok || controller.signal.aborted) return;
        const json = await res.json() as TopInvestorsResponse;
        if (!controller.signal.aborted) setData(json);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          loadStateRef.current?.('ready');
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (loading) {
      setMountLoader(true);
      setMountLoaderFading(false);
      return;
    }
    if (!mountLoader || mountLoaderFading) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMountLoader(false);
      return;
    }
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setMountLoaderFading(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [loading, mountLoader, mountLoaderFading]);

  useEffect(() => {
    if (!mountLoaderFading) return;
    const fallback = window.setTimeout(() => {
      setMountLoader(false);
      setMountLoaderFading(false);
    }, 600);
    return () => window.clearTimeout(fallback);
  }, [mountLoaderFading]);

  useEffect(() => {
    if (loading) {
      setListFadedIn(false);
      return;
    }
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setListFadedIn(true);
      return;
    }
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setListFadedIn(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [loading]);

  useEffect(() => {
    viewportRef.current?.scrollTo({ top: 0 });
  }, [assetFilter]);

  const items = data ? data[assetFilter] : [];

  return (
    <section
      className={styles.investorsSection}
      aria-label="Top investors"
      aria-busy={loading || (mountLoader && !mountLoaderFading)}
    >
      <div className={styles.investorsViewport} ref={viewportRef} tabIndex={0}>
        {mountLoader && (
          <div
            className={`${styles.investorsLoader}${mountLoaderFading ? ` ${styles.investorsLoaderFadeOut}` : ''}`}
            role="status"
            aria-label="Loading best investors"
            aria-hidden={mountLoaderFading || undefined}
            onTransitionEnd={(event) => {
              if (event.propertyName !== 'opacity' || !mountLoaderFading) return;
              setMountLoader(false);
              setMountLoaderFading(false);
            }}
          >
            <span className={styles.investorsLoaderRing} aria-hidden="true" />
          </div>
        )}
        {!loading && (
          <div className={`${styles.investorsFade}${listFadedIn ? ` ${styles.investorsFadeVisible}` : ''}`}>
            {!items.length ? (
              <div className={styles.investorsState}>
                {assetFilter === 'stocks'
                  ? 'No ranked stock investors yet.'
                  : assetFilter === 'crypto'
                    ? 'No ranked crypto investors yet.'
                    : 'No ranked investors yet.'}
              </div>
            ) : (
              <ol className={styles.investorsList}>
                {items.map((item) => {
                  const positive = item.returnPercent > 0;
                  const negative = item.returnPercent < 0;
                  return (
                    <li key={`${item.returnPeriod}-${item.handle}`} className={styles.investorRow}>
                      <Link href={`/${encodeURIComponent(item.handle)}`} className={styles.investorLink}>
                        <span className={styles.investorRank}>#{item.rank}</span>
                        <InvestorAvatar item={item} />
                        <span className={styles.investorIdentity}>
                          <span className={styles.investorName}>{item.name}</span>
                          <span className={styles.investorHandle}>@{item.handle}</span>
                        </span>
                        <span
                          className={`${styles.investorReturn}${positive ? ` ${styles.investorReturnGain}` : negative ? ` ${styles.investorReturnLoss}` : ''}`}
                        >
                          <span className={styles.investorReturnValue}>{formatReturn(item.returnPercent)}</span>
                          <span className={styles.investorReturnPeriod}>{item.returnPeriod}</span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

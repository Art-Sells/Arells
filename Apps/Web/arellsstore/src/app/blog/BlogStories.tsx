'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import feed from '../../components/Home/LiveAgentFeed.module.css';
import styles from './blog.module.css';

/** Shows the Home feed’s loading circle until the first story’s image loads, then fades the stories in. */
export default function BlogStories({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const image = root.current?.querySelector('img');
    const done = () => setLoaded(true);
    // The image can finish, or fail, before this page is interactive.
    if (!image || image.complete) {
      done();
      return;
    }
    image.addEventListener('load', done);
    image.addEventListener('error', done);
    return () => {
      image.removeEventListener('load', done);
      image.removeEventListener('error', done);
    };
  }, []);

  return (
    <div ref={root} className={styles.stories} aria-busy={!loaded}>
      <div
        className={`${feed.loader} ${feed.mountLoader} ${styles.storiesLoader}${loaded ? ` ${feed.mountLoaderFadeOut}` : ''}`}
        role="status"
        aria-label="Loading stories"
        aria-hidden={loaded || undefined}
      >
        <span className={feed.loaderRing} aria-hidden="true" />
      </div>
      <div className={`${styles.storiesFade}${loaded ? ` ${styles.storiesFadeVisible}` : ''}`}>{children}</div>
    </div>
  );
}

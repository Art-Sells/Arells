'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import HomeAboutMountLoader from '../../components/HomeAboutMountLoader';

const AboutPageClient = () => {
  const router = useRouter();
  const [aboutSlideIn, setAboutSlideIn] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setAboutSlideIn(true), 50);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const prevHtml = document.documentElement.style.getPropertyValue('--app-bg');
    const prevBody = document.body.style.getPropertyValue('--app-bg');
    const bg = 'var(--page-accent-tint)';
    document.documentElement.style.setProperty('--app-bg', bg);
    document.body.style.setProperty('--app-bg', bg);
    document.documentElement.style.backgroundColor = bg;
    document.body.style.backgroundColor = bg;
    return () => {
      if (prevHtml) document.documentElement.style.setProperty('--app-bg', prevHtml);
      else document.documentElement.style.removeProperty('--app-bg');
      if (prevBody) document.body.style.setProperty('--app-bg', prevBody);
      else document.body.style.removeProperty('--app-bg');
    };
  }, []);


  return (
    <>
      <HomeAboutMountLoader />
      <div className="about-page">
        <div className={`about-card shadow-border-wrap${aboutSlideIn ? ' page-slide-in' : ''}`}>
          <span className="shadow-border" aria-hidden="true" />
          <div className="about-icon-wrap">
            <Link href="/" className="asset-action-button about-icon-button" aria-label="Arells" tabIndex={-1}>
              <span className="about-icon" aria-hidden="true" />
            </Link>
          </div>
          <div className={`about-content${aboutSlideIn ? ' page-slide-in' : ''}`}>
            <div className="about-section about-section--outer myinv-accent-border">
              <div className="about-section about-section--lead myinv-accent-border">
                <p className="about-text about-text--outer">
                  Arells is on a mission to help investments never&nbsp;die.
                </p>
              </div>
              <div className="about-section about-section--mid myinv-accent-border">
                <div className="about-section about-section--mid-body myinv-accent-border">
                  <p className="about-text about-text--mid">
                    We are currently in Phase One of our mission.
                  </p>
                </div>
                <div className="about-section about-section--mid-body myinv-accent-border">
                  <div className="about-phase-copy-column">
                    <p className="about-text about-text--mid">
                      <strong>Phase One</strong>
                    </p>
                    <span className="about-phase-title-rule" aria-hidden="true" />
                    <p className="about-text about-text--mid">Agentic Collaborative Finance</p>
                    <div className="about-section about-section--mid-body myinv-accent-border">
                      <div className="about-phase-copy-column">
                        <p className="about-text about-text--mid about-genre-text about-genre-lead">A new financial category</p>
                        <span className="about-phase-title-rule" aria-hidden="true" />
                        <p className="about-text about-text--mid about-genre-text">
                          <strong>Agentic Collaborative Finance (ACF)</strong>
                        </p>
                        <span className="about-phase-title-rule" aria-hidden="true" />
                        <p className="about-text about-text--mid about-genre-text about-genre-body">
                          A financial category where AI collaborates to help your investments never&nbsp;die.
                        </p>
                      </div>
                      <div className="about-section about-section--cta myinv-accent-border about-genre-cta">
                        <button
                          type="button"
                          onClick={() => router.push('/signin')}
                          className="asset-range-button myinv-range-button about-cta-button"
                        >
                          Sign In
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="about-section about-section--mid-body myinv-accent-border">
                  <div className="about-phase-copy-column">
                    <p className="about-text about-text--mid">
                      <strong>Phase Two</strong>
                    </p>
                    <span className="about-phase-title-rule" aria-hidden="true" />
                    <p className="about-text about-text--mid">Build Vavity</p>
                    <div className="about-section about-section--mid-body myinv-accent-border">
                      <div className="about-phase-copy-column">
                        <p className="about-text about-text--mid about-genre-text about-genre-lead">A new financial architecture</p>
                        <span className="about-phase-title-rule" aria-hidden="true" />
                        <p className="about-text about-text--mid about-genre-text">
                          <strong>VAVITY</strong>
                        </p>
                        <span className="about-phase-title-rule" aria-hidden="true" />
                        <p className="about-text about-text--mid about-genre-text about-genre-body">
                          An anti-gravity pricing system that anchors asset prices before they fall.
                        </p>
                      </div>
                      <div className="about-section about-section--cta myinv-accent-border about-genre-cta">
                        <button
                          type="button"
                          onClick={() => window.open('/vavity', '_blank')}
                          className="asset-range-button myinv-range-button about-cta-button"
                        >
                          Learn more
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="about-section about-section--mid-body myinv-accent-border">
                  <div className="about-phase-copy-column">
                    <p className="about-text about-text--mid">
                      <strong>Blog</strong>
                    </p>
                    <div className="about-section about-section--cta myinv-accent-border about-genre-cta">
                      <Link href="/blog" className="asset-range-button myinv-range-button about-cta-button">
                        Read
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default AboutPageClient;

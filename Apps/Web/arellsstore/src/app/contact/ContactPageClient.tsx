'use client';

import React, { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import HomeAboutMountLoader from '../../components/HomeAboutMountLoader';
import AuthSuccessArellsMark from '../../components/Auth/AuthSuccessArellsMark';
import { formatAuthErrorMessage } from '../../lib/auth/formatAuthErrorMessage';
import { EMAIL_RE, normalizeEmail } from '../../lib/auth/normalize';
import { AUTH_COLLAPSE_SCROLL_TOP_MS, scrollDocumentToTopOverMs } from '../../lib/client/documentScroll';

const EXPAND_MS = 450;
const FADE_MS = 48;
const COLLAPSE_MS = 1500;

type ContactPhase = 'form' | 'exiting' | 'sent';

const ContactPageClient = () => {
  const [slideIn, setSlideIn] = useState(false);
  const [phase, setPhase] = useState<ContactPhase>('form');
  const [revealSuccess, setRevealSuccess] = useState(false);
  const [email, setEmail] = useState('');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [statusError, setStatusError] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusVisible, setStatusVisible] = useState(false);

  function clearStatus() {
    if (!status && !statusText) return;
    setStatus('');
    setStatusError(false);
  }

  useEffect(() => {
    const t = setTimeout(() => setSlideIn(true), 50);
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

  // Validation / API error: height up, then fade in (policy slot).
  useEffect(() => {
    if (status) {
      setStatusText(status);
      setStatusOpen(false);
      setStatusVisible(false);
      let fade = 0;
      const expand = window.setTimeout(() => {
        setStatusOpen(true);
        fade = window.setTimeout(() => setStatusVisible(true), EXPAND_MS);
      }, FADE_MS);
      return () => {
        window.clearTimeout(expand);
        window.clearTimeout(fade);
      };
    }
    setStatusVisible(false);
    let clear = 0;
    const collapse = window.setTimeout(() => {
      setStatusOpen(false);
      clear = window.setTimeout(() => setStatusText(''), EXPAND_MS);
    }, 500);
    return () => {
      window.clearTimeout(collapse);
      window.clearTimeout(clear);
    };
  }, [status]);

  // Send success: form height-down + Arells mark, then swap to sent.
  useEffect(() => {
    if (phase !== 'exiting') return;
    const t = window.setTimeout(() => setPhase('sent'), COLLAPSE_MS);
    return () => window.clearTimeout(t);
  }, [phase]);

  useEffect(() => {
    if (phase !== 'exiting') return;
    return scrollDocumentToTopOverMs(AUTH_COLLAPSE_SCROLL_TOP_MS);
  }, [phase]);

  useEffect(() => {
    if (phase !== 'sent') {
      setRevealSuccess(false);
      return;
    }
    let innerRaf = 0;
    const outerRaf = requestAnimationFrame(() => {
      innerRaf = requestAnimationFrame(() => setRevealSuccess(true));
    });
    return () => {
      cancelAnimationFrame(outerRaf);
      if (innerRaf) cancelAnimationFrame(innerRaf);
    };
  }, [phase]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || phase !== 'form') return;
    setStatus('');
    setStatusError(false);
    const em = normalizeEmail(email);
    if (!em) {
      setStatusError(true);
      setStatus('Please enter your email.');
      return;
    }
    if (!EMAIL_RE.test(em)) {
      setStatusError(true);
      setStatus('Email format is incorrect.');
      return;
    }
    if (!title.trim()) {
      setStatusError(true);
      setStatus('Please enter a title.');
      return;
    }
    if (!message.trim()) {
      setStatusError(true);
      setStatus('Please enter a message.');
      return;
    }
    setBusy(true);
    try {
      const response = await fetch('/api/contact', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: em, title: title.trim(), message: message.trim() }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof data?.error === 'string' ? data.error : 'Couldn’t send your message.');
      }
      setStatus('');
      setStatusError(false);
      setTitle('');
      setMessage('');
      setPhase('exiting');
    } catch (error) {
      setStatusError(true);
      setStatus(error instanceof Error ? error.message : 'Couldn’t send your message.');
    } finally {
      setBusy(false);
    }
  }

  const formDisabled = busy || phase === 'exiting';
  const showMark = phase === 'exiting' || phase === 'sent';

  return (
    <>
      <HomeAboutMountLoader />
      <div className="about-page privacy-page contact-page">
        <div className={`about-card privacy-card shadow-border-wrap${slideIn ? ' page-slide-in' : ''}`}>
          <span className="shadow-border" aria-hidden="true" />
          <div className="about-icon-wrap">
            <Link href="/" className="asset-action-button about-icon-button" aria-label="Arells" tabIndex={-1}>
              <span className="about-icon" aria-hidden="true" />
            </Link>
          </div>
          <div className={`about-content privacy-content${slideIn ? ' page-slide-in' : ''}`}>
            <div className="about-section about-section--outer myinv-accent-border">
              <div className="about-section about-section--lead myinv-accent-border">
                <p className="about-text about-text--mid privacy-title">Contact</p>
              </div>

              <div className="about-section about-section--mid myinv-accent-border">
                <section className="about-section about-section--mid-body myinv-accent-border privacy-block">
                  {phase === 'sent' ? (
                    <div className={`auth-success-reveal${revealSuccess ? ' is-open' : ''}`}>
                      <div className="auth-success-reveal-inner">
                        <div className="auth-verify-sent contact-success-sent" aria-live="polite">
                          <p className="auth-verify-sent-title auth-verify-sent-title--black">
                            Message sent.
                          </p>
                          <p className="contact-success-sent-sub">We’ll get back to you.</p>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {phase === 'form' || phase === 'exiting' ? (
                    <div
                      className={`auth-form-collapse-wrap${phase === 'exiting' ? ' is-collapsing' : ''}`}
                    >
                      <div
                        className={`auth-form-collapse-inner${
                          phase === 'exiting' ? ' auth-form-collapse-inner--inactive' : ''
                        }`}
                      >
                        <form
                          className="contact-form"
                          onSubmit={(event) => void onSubmit(event)}
                          noValidate
                        >
                          <label className="auth-label" htmlFor="contact-email">
                            Email
                          </label>
                          <input
                            id="contact-email"
                            className="auth-input"
                            type="email"
                            autoComplete="email"
                            value={email}
                            onChange={(event) => {
                              setEmail(event.target.value);
                              clearStatus();
                            }}
                            disabled={formDisabled}
                          />
                          <label className="auth-label" htmlFor="contact-title">
                            Title
                          </label>
                          <input
                            id="contact-title"
                            className="auth-input"
                            type="text"
                            maxLength={120}
                            value={title}
                            onChange={(event) => {
                              setTitle(event.target.value);
                              clearStatus();
                            }}
                            disabled={formDisabled}
                          />
                          <label className="auth-label" htmlFor="contact-message">
                            Message
                          </label>
                          <textarea
                            id="contact-message"
                            className="auth-input contact-message"
                            maxLength={4000}
                            rows={6}
                            value={message}
                            onChange={(event) => {
                              setMessage(event.target.value);
                              clearStatus();
                            }}
                            disabled={formDisabled}
                          />
                          <div
                            className={`auth-message-slot auth-message-slot--policy contact-status-slot${
                              statusOpen ? ' auth-message-slot--policy-expanded' : ''
                            }`}
                            aria-hidden={!statusVisible || !statusText}
                          >
                            {statusText ? (
                              <p
                                className={`auth-message contact-status${
                                  statusError ? ' auth-message--error' : ' contact-status--ok'
                                }${statusVisible ? ' auth-message--visible' : ''}`}
                                role={
                                  statusVisible ? (statusError ? 'alert' : 'status') : undefined
                                }
                              >
                                {statusError ? formatAuthErrorMessage(statusText) : statusText}
                              </p>
                            ) : null}
                          </div>
                          <button
                            type="submit"
                            className="auth-submit auth-submit--accent asset-range-button myinv-range-button"
                            disabled={formDisabled}
                          >
                            {busy ? 'Sending…' : 'Send'}
                          </button>
                        </form>
                      </div>
                    </div>
                  ) : null}
                </section>
              </div>
            </div>
          </div>
        </div>
        {showMark ? (
          <div className="auth-below-card-outer contact-below-card">
            <AuthSuccessArellsMark />
          </div>
        ) : null}
      </div>
    </>
  );
};

export default ContactPageClient;

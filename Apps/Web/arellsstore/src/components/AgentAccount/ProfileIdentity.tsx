'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type { AgentOwnerView } from '../../lib/server/agentProfiles';
import { AVATAR_ACCEPT, makeAvatarUpload } from './avatarPhoto';
import { EditIcon, ProfileIcon } from '../common/NavIcons';
import styles from './AgentAccount.module.css';

const PROFILE_ENDPOINT = '/api/agent-profile';
const NAME = /^[\p{L}\p{N}]+(?:[ .'’-][\p{L}\p{N}]+)*$/u;
const INVALID_NAME = 'Use 2–40 characters: letters, numbers, spaces, periods, apostrophes or hyphens.';

async function send<T>(url: string, method: 'PATCH' | 'POST', body: object, fallback: string): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(typeof data?.error === 'string' ? data.error : fallback);
  return data as T;
}

/** `ownerId` is set only on the owner's own profile, which adds the photo button. */
export function ProfilePhoto({ avatarUrl, ownerId }: { avatarUrl: string | null; ownerId?: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const revealed = useRef(false);
  // Keep the saved S3-backed URL in state so reloads never drop it during the fade.
  const [photo, setPhoto] = useState(avatarUrl);
  const [ready, setReady] = useState(false);
  const [settled, setSettled] = useState(!avatarUrl);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function beginFade(url: string | null) {
    revealed.current = false;
    setPhoto(url);
    setReady(false);
    setSettled(!url);
  }

  function reveal() {
    if (revealed.current) return;
    revealed.current = true;
    const show = () => {
      setReady(true);
      // Fallback when opacity doesn't transition (reduced motion).
      if (typeof window !== 'undefined') window.setTimeout(() => setSettled(true), 700);
    };
    // Double-rAF so opacity:0 paints before the fade runs.
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setReady(true);
      setSettled(true);
      return;
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(show);
    });
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    const file = field.files?.[0];
    if (!file || !ownerId || saving) return;
    setSaving(true);
    setError('');
    try {
      const data = await makeAvatarUpload(file);
      const { profile } = await send<{ profile: Pick<AgentOwnerView, 'avatarUrl'> }>(
        `${PROFILE_ENDPOINT}/avatar`, 'POST', { id: ownerId, data }, 'Couldn’t save your photo.');
      beginFade(profile.avatarUrl);
      router.refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Couldn’t save your photo.');
    } finally {
      field.value = '';
      setSaving(false);
    }
  }

  return (
    <>
      <div className={styles.photo}>
        {/* Default only when there is no saved photo — never flash it under a real photo on mount. */}
        {!photo && (
          <span className={`${styles.avatar} ${styles.avatarDefault}`} aria-hidden="true" data-default="true">
            <ProfileIcon size="100%" />
          </span>
        )}
        {photo && (
          // eslint-disable-next-line @next/next/no-img-element -- revisioned user or public portfolio avatar
          <img
            className={`${styles.avatar}${settled ? '' : ` ${styles.avatarIncoming}`}`}
            src={photo}
            alt=""
            width={88}
            height={88}
            referrerPolicy="no-referrer"
            data-ready={ready ? 'true' : undefined}
            onLoad={reveal}
            onError={() => beginFade(null)}
            onTransitionEnd={(event) => {
              if (!event.propertyName || event.propertyName === 'opacity') setSettled(true);
            }}
            ref={(node) => {
              // Cached images can skip onLoad; complete + naturalWidth means the bytes are ready.
              if (node?.complete && node.naturalWidth > 0) reveal();
            }}
          />
        )}
        {saving && <span className={styles.photoRing} aria-hidden="true" />}
        {ownerId && (
          <>
            <input ref={input} type="file" accept={AVATAR_ACCEPT} hidden onChange={(event) => void upload(event)} />
            <button type="button" className={styles.photoButton} disabled={saving} aria-busy={saving}
              aria-label={saving ? 'Saving photo' : 'Change photo'} onClick={() => input.current?.click()}>
              <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
                <path fill="currentColor" fillRule="evenodd"
                  d="M9.2 3.5 7.6 5.5H5.25A2.25 2.25 0 0 0 3 7.75v9.5A2.25 2.25 0 0 0 5.25 19.5h13.5A2.25 2.25 0 0 0 21 17.25v-9.5A2.25 2.25 0 0 0 18.75 5.5H16.4l-1.6-2H9.2zM12 15.75a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5z" />
              </svg>
            </button>
          </>
        )}
      </div>
      {error && <p className={`${styles.note} ${styles.photoError}`} data-error="true" role="alert">{error}</p>}
    </>
  );
}

/** `ownerId` is set only on the owner's own profile, which adds the edit button. */
export function ProfileName({ name, ownerId }: { name: string; ownerId?: string }) {
  const router = useRouter();
  const [shown, setShown] = useState(name);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft === null || !ownerId || saving) return;
    const next = draft.normalize('NFKC').trim().replace(/ +/g, ' ');
    if (next === shown) {
      setDraft(null);
      return;
    }
    if (next.length < 2 || next.length > 40 || !NAME.test(next)) {
      setError(INVALID_NAME);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { profile } = await send<{ profile: Pick<AgentOwnerView, 'name'> }>(
        PROFILE_ENDPOINT, 'PATCH', { id: ownerId, name: next }, 'Couldn’t save your name.');
      setShown(profile.name);
      setDraft(null);
      router.refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Couldn’t save your name.');
    } finally {
      setSaving(false);
    }
  }

  if (draft === null) {
    return (
      <div className={styles.nameRow}>
        <h1 className={styles.name}>{shown}</h1>
        {ownerId && (
          <button type="button" className={styles.editButton} aria-label="Edit name"
            onClick={() => { setDraft(shown); setError(''); }}>
            <span className={styles.editIcon} aria-hidden="true"><EditIcon /></span>
          </button>
        )}
      </div>
    );
  }

  return (
    <form className={styles.nameForm} onSubmit={(event) => void save(event)}>
      <div className={styles.nameFields}>
        <input className={styles.nameInput} value={draft} maxLength={40} aria-label="Name" autoFocus
          autoComplete="off" spellCheck={false} disabled={saving} aria-invalid={Boolean(error)}
          aria-describedby={error ? 'agent-name-error' : undefined}
          onChange={(event) => { setDraft(event.target.value); setError(''); }}
          onKeyDown={(event) => { if (event.key === 'Escape' && !saving) setDraft(null); }} />
        <button type="submit" className={styles.button} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
      {error && <p id="agent-name-error" className={styles.note} data-error="true" role="alert">{error}</p>}
    </form>
  );
}

'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Avatar, FeedAge, FeedPerformanceBadge, NameLink } from '../../components/Home/LiveAgentFeed';
import type { FeedAuthor } from '../../lib/agentFeed';
import { titleOpacity, visibleDialogueAt, type DialogueCue, type SpeakerRole, type TitleCards } from '../../lib/sacfmPlayback';
import styles from './page.module.css';

type Profile = FeedAuthor & { changePercent: number | null };
type DialogueBySpeaker = Readonly<Record<SpeakerRole, string>>;
const EMPTY_DIALOGUE: DialogueBySpeaker = { poster: '', responder: '' };

function clock(seconds: number) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export default function ConversationPlayer({ videoUrl, pictureScale, poster, responder, postedAt, now, cues, titles }: {
  videoUrl: string;
  pictureScale?: number;
  poster: Profile;
  responder: Profile;
  postedAt: string;
  now: number;
  cues: readonly DialogueCue[];
  titles?: TitleCards;
}) {
  const [dialogue, setDialogue] = useState(EMPTY_DIALOGUE);
  const currentDialogue = useRef(EMPTY_DIALOGUE);
  const frame = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const firstTitleRef = useRef<HTMLDivElement>(null);
  const secondTitleRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [muted, setMuted] = useState(true);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [failed, setFailed] = useState(false);
  const seekPosition = Math.min(position, duration);

  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const showDialogue = (next: DialogueBySpeaker) => {
    if (currentDialogue.current.poster === next.poster && currentDialogue.current.responder === next.responder) return;
    currentDialogue.current = next;
    setDialogue(next);
  };
  const stop = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setAdvancing(false);
  };
  const sync = (video: HTMLVideoElement) => {
    const time = video.currentTime;
    showDialogue({
      poster: visibleDialogueAt(cues, time, 'poster')?.text ?? '',
      responder: visibleDialogueAt(cues, time, 'responder')?.text ?? '',
    });
    if (titles && firstTitleRef.current) {
      firstTitleRef.current.style.opacity = String(titleOpacity(titles, 0, time));
    }
    if (titles && secondTitleRef.current) {
      secondTitleRef.current.style.opacity = String(titleOpacity(titles, 1, time));
    }
  };
  const finish = (video: HTMLVideoElement) => {
    stop();
    setPlaying(false);
    setPosition(video.currentTime);
  };
  const start = (video: HTMLVideoElement) => {
    sync(video);
    if (video.paused || video.ended || video.seeking || video.readyState < 3) return;
    setAdvancing(true);
    if ((!cues.length && !titles) || frame.current !== null) return;
    const tick = () => {
      frame.current = null;
      if (video.paused || video.ended || video.seeking || video.readyState < 3) {
        stop();
        return;
      }
      sync(video);
      frame.current = requestAnimationFrame(tick);
    };
    tick();
  };
  const togglePlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => setPlaying(false));
    } else {
      video.pause();
    }
  };
  const playbackLabel = playing ? 'Pause' : 'Play';
  const soundLabel = muted ? 'Unmute' : 'Mute';

  return (
    <>
      <div className={styles.videoBox}>
        <div className={styles.videoFrame}>
          <video ref={videoRef} className={styles.video} src={videoUrl} autoPlay muted={muted} playsInline
            style={pictureScale ? { transform: `scale(${pictureScale})` } : undefined}
            disablePictureInPicture disableRemotePlayback preload="metadata"
            aria-label={`${poster.name} and ${responder.name} talking`}
            onLoadedMetadata={({ currentTarget: video }) => {
              setDuration(Number.isFinite(video.duration) ? video.duration : 0);
              sync(video);
            }}
            onTimeUpdate={({ currentTarget: video }) => {
              setPosition(video.currentTime);
              // Autoplay may already be underway when this client component hydrates.
              setPlaying(!video.paused && !video.ended);
              start(video);
            }}
            onPlay={({ currentTarget }) => { setPlaying(true); sync(currentTarget); }}
            onPlaying={({ currentTarget }) => { setPlaying(true); start(currentTarget); }}
            onSeeked={({ currentTarget }) => start(currentTarget)}
            onPause={({ currentTarget: video }) => { stop(); setPlaying(false); sync(video); }}
            onVolumeChange={({ currentTarget }) => setMuted(currentTarget.muted)}
            onWaiting={stop} onSeeking={stop}
            onEnded={({ currentTarget }) => { finish(currentTarget); sync(currentTarget); }}
            onError={({ currentTarget }) => { finish(currentTarget); showDialogue(EMPTY_DIALOGUE); setFailed(true); }}
          />
          {titles && (
            <div className={styles.titleOverlay}>
              <div ref={firstTitleRef} className={styles.titleCard}>
                {titles.date.map((line) => <span key={line}>{line}</span>)}
              </div>
              {titles.time ? <div ref={secondTitleRef} className={styles.titleCard}><span>{titles.time}</span></div> : null}
            </div>
          )}
          <FeedAge createdAt={postedAt} now={now} format="video" className={styles.videoAge} />
        </div>
        <div className={styles.controls} role="group" aria-label="Video playback">
          <button type="button" onClick={togglePlayback} disabled={failed} aria-label={playbackLabel} title={playbackLabel}>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
              <path d={playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4v16l13-8z'} />
            </svg>
          </button>
          <input type="range" aria-label="Seek" aria-valuetext={`${clock(position)} of ${clock(duration)}`}
            min="0" max={duration || 1} step="0.05" value={seekPosition}
            style={{ '--seek-progress': `${duration ? seekPosition / duration * 100 : 0}%` } as CSSProperties}
            disabled={!duration || failed} onChange={(event) => {
              const video = videoRef.current;
              if (!video) return;
              video.currentTime = Number(event.currentTarget.value);
              setPosition(video.currentTime);
              sync(video);
            }}
          />
          <span className={styles.runtime} aria-hidden="true">{clock(position)} / {clock(duration)}</span>
          <button type="button" disabled={failed} aria-label={soundLabel} title={soundLabel} onClick={() => {
            const video = videoRef.current;
            if (video) video.muted = !video.muted;
          }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
              strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M11 5 6 9H3v6h3l5 4z" />
              <path d={muted ? 'm16 9 6 6m0-6-6 6' : 'M15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12'} />
            </svg>
          </button>
        </div>
        {failed && <p className={styles.unavailable} role="status">Video unavailable. Refresh to try again.</p>}
      </div>
      <section className={styles.profiles} aria-label="Conversation profiles">
        {(['poster', 'responder'] as const).map((role) => {
          const author = role === 'poster' ? poster : responder;
          const phrases = cues.filter((cue) => cue.speaker === role);
          const text = phrases.length ? dialogue[role] : '';
          const hidePlaceholder = phrases.length > 0 && (advancing || Boolean(text));
          return (
            <div key={role} className={`${styles.person} ${role === 'responder' ? styles.reply : ''}`}>
              <Avatar author={author} size={role === 'poster' ? 48 : 28} />
              <div className={styles.personDetails}>
                <div className={styles.personHeader}>
                  <strong><NameLink author={author} /></strong>
                  {author.changePercent === null
                    ? <p className={styles.unavailable}>Return unavailable</p>
                    : <FeedPerformanceBadge changePercent={author.changePercent} />}
                </div>
                <div className={styles.dialogueSlot}>
                  {phrases.map((cue) => (
                    <span key={cue.start} className={styles.dialogueMeasure} aria-hidden="true">{cue.text}</span>
                  ))}
                  <span className={styles.dialoguePlaceholder} data-hidden={hidePlaceholder} aria-hidden="true" />
                  <p className={styles.dialogue}>{text}</p>
                </div>
              </div>
            </div>
          );
        })}
      </section>
    </>
  );
}

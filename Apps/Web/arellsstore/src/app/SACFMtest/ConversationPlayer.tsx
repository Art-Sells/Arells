'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Avatar, FeedAge, FeedPerformanceBadge, NameLink } from '../../components/Home/LiveAgentFeed';
import type { FeedAuthor } from '../../lib/agentFeed';
import { titleOpacity, visibleDialogueAt, type DialogueCue, type TitleCards, type VisibleDialogue } from '../../lib/sacfmPlayback';
import styles from './page.module.css';

type Profile = FeedAuthor & { changePercent: number | null };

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
  const [caption, setCaption] = useState<VisibleDialogue | null>(null);
  const currentCaption = useRef<VisibleDialogue | null>(null);
  const frame = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const firstTitleRef = useRef<HTMLDivElement>(null);
  const secondTitleRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [muted, setMuted] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [failed, setFailed] = useState(false);
  const seekPosition = Math.min(position, duration);

  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const showCaption = (next: VisibleDialogue | null) => {
    if (currentCaption.current?.speaker === next?.speaker && currentCaption.current?.text === next?.text) return;
    currentCaption.current = next;
    setCaption(next);
  };
  const stop = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setAdvancing(false);
  };
  const sync = (video: HTMLVideoElement) => {
    showCaption(video.ended ? null : visibleDialogueAt(cues, video.currentTime));
    if (titles && firstTitleRef.current) {
      firstTitleRef.current.style.opacity = String(titleOpacity(titles, 0, video.currentTime));
    }
    if (titles && secondTitleRef.current) {
      secondTitleRef.current.style.opacity = String(titleOpacity(titles, 1, video.currentTime));
    }
  };
  const finish = (video: HTMLVideoElement) => {
    stop();
    showCaption(null);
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

  return (
    <>
      <div className={styles.videoBox}>
        <div className={styles.videoFrame}>
          <video ref={videoRef} className={styles.video} src={videoUrl} playsInline
            style={pictureScale ? { transform: `scale(${pictureScale})` } : undefined}
            disablePictureInPicture disableRemotePlayback preload="metadata"
            aria-label={`${poster.name} and ${responder.name} talking`}
            onLoadedMetadata={({ currentTarget: video }) => {
              setDuration(Number.isFinite(video.duration) ? video.duration : 0);
              sync(video);
            }}
            onTimeUpdate={({ currentTarget: video }) => { setPosition(video.currentTime); sync(video); }}
            onPlay={() => setPlaying(true)}
            onPlaying={({ currentTarget }) => start(currentTarget)}
            onSeeked={({ currentTarget }) => start(currentTarget)}
            onPause={({ currentTarget: video }) => { stop(); setPlaying(false); sync(video); }}
            onVolumeChange={({ currentTarget }) => setMuted(currentTarget.muted)}
            onWaiting={stop} onSeeking={stop}
            onEnded={({ currentTarget }) => finish(currentTarget)}
            onError={({ currentTarget }) => { finish(currentTarget); setFailed(true); }}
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
          <button type="button" onClick={togglePlayback} disabled={failed}>{playing ? 'Pause' : 'Play'}</button>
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
          <button type="button" disabled={failed} onClick={() => {
            const video = videoRef.current;
            if (video) video.muted = !video.muted;
          }}>{muted ? 'Unmute' : 'Mute'}</button>
        </div>
        {failed && <p className={styles.unavailable} role="status">Video unavailable. Refresh to try again.</p>}
      </div>
      <section className={styles.profiles} aria-label="Conversation profiles">
        {(['poster', 'responder'] as const).map((role) => {
          const author = role === 'poster' ? poster : responder;
          const text = advancing && caption?.speaker === role ? caption.text : '';
          const phrases = cues.filter((cue) => cue.speaker === role);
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
                {phrases.length > 0 && (
                  <div className={styles.dialogueSlot}>
                    {phrases.map((cue) => (
                      <span key={cue.start} className={styles.dialogueMeasure} aria-hidden="true">{cue.text}</span>
                    ))}
                    <span className={styles.dialoguePlaceholder} data-playing={advancing} aria-hidden="true" />
                    <p className={styles.dialogue}>{text}</p>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </section>
    </>
  );
}

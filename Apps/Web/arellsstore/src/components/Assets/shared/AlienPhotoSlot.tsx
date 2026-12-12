'use client';

import { useId, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

const PLACEHOLDER_SRC = '/images/banners/assets/crypto/Bitcoin/Posters/personalalienplaceholder.jpg';
const THEME_VARS = [
  '--asset-line-color',
  '--asset-hover-dot-color',
  '--asset-range-button-label-color',
  '--asset-slogan-color',
  '--myinv-accent-color',
];

export default function AlienPhotoSlot({ assetId, assetName }: { assetId: string; assetName?: string }) {
  const titleId = useId();
  const [dialogStyle, setDialogStyle] = useState<CSSProperties | null>(null);
  const name = assetName?.trim() || 'Asset';
  const mobile = ['Add a photo of your', 'face to include', 'yourself in The', `${name} Alien Race`, 'episodes'];
  const desktop = ['Add a photo of your face to include', `yourself in The ${name} Alien Race`, 'episodes'];

  function showComingSoon(trigger: HTMLButtonElement) {
    const computed = window.getComputedStyle(trigger);
    setDialogStyle(Object.fromEntries(THEME_VARS.map((variable) => [variable, computed.getPropertyValue(variable).trim()])
      .filter(([, value]) => value)));
  }

  const close = () => setDialogStyle(null);
  return (
    <div className={`asset-alien-photo-slot asset-alien-photo-slot--${assetId}`}>
      <button type="button" className="asset-alien-photo-hit" onClick={(event) => showComingSoon(event.currentTarget)}
        aria-expanded={dialogStyle !== null} aria-haspopup="dialog" aria-label="Create Character">
        <span className="asset-alien-photo-slot-placeholder-wrap">
          {/* eslint-disable-next-line @next/next/no-img-element -- shared asset placeholder */}
          <img className="asset-alien-photo-slot-placeholder" src={PLACEHOLDER_SRC} alt="" aria-hidden="true" />
        </span>
        <span className="asset-alien-photo-label">
          {desktop.map((line) => <span className="asset-alien-photo-label-line asset-alien-photo-label-line--desktop" key={line}>{line}</span>)}
          {mobile.map((line) => <span className="asset-alien-photo-label-line asset-alien-photo-label-line--mobile" key={line}>{line}</span>)}
        </span>
        <span className="asset-alien-photo-plus" aria-hidden="true">
          <span className="asset-alien-photo-create-character-icon" />
          <span>Create Character</span>
        </span>
      </button>
      {dialogStyle && createPortal(
        <div className="blood-overlay is-visible" style={dialogStyle} onClick={close} role="presentation">
          <div className="blood-overlay-card blood-overlay-card--coming-soon" role="dialog" aria-modal="true"
            aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
            <span className="blood-overlay-icon" aria-hidden="true" />
            <p id={titleId} className="blood-overlay-copy">
              <span className="blood-overlay-line">Add yourself</span>
              <span className="blood-overlay-line">inside the</span>
              <span className="blood-overlay-line">{name}</span>
              <span className="blood-overlay-line">Alien Race</span>
              <span className="blood-overlay-line">Episodes.</span>
            </p>
            <button type="button" className="asset-range-button blood-ok" onClick={close}>Ok</button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

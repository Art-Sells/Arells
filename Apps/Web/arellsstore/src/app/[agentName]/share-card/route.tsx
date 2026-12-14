import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import sharp from 'sharp';
import { readAgentAvatar } from '../../../lib/server/agentProfiles';
import {
  findAgentProfile, readShareCard, SHARE_CARD_SIZE, type FoundAgentProfile, type ShareCard,
} from '../../../lib/server/profilePage';
import { getSiteMetadataBase } from '../../../lib/siteMetadataBase';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const FONT = 'Liberation Sans';
const INK = '#232322';
const MUTED = '#54504f';
const SILVER = '#c0c0c0';
const RESULT_COLORS = { gain: '#246145', loss: '#a3213d', flat: MUTED } as const;
const PHOTO = 300;
const RING = 8;
const PHOTO_PIXELS = 460;
const PREVIEW_PHOTO = /^\/images\/home\/agent-preview\/[\w-]+\.webp$/;

type Params = { params: { agentName: string } };

function once<T>(load: () => Promise<T>) {
  let pending: Promise<T> | null = null;
  return () => (pending ??= load().catch((error) => {
    pending = null;
    throw error;
  }));
}

// Keep each disk path a literal (or a single folder) so build tracing doesn't copy all of public/.
async function publicFile(diskPath: string, publicPath: string): Promise<Buffer> {
  try {
    return await readFile(diskPath);
  } catch {
    // Hosts that don't ship public/ beside the server still serve it from the site's CDN.
    const response = await fetch(new URL(publicPath, getSiteMetadataBase()), { cache: 'no-store' });
    if (!response.ok) throw new Error(`Couldn’t load ${publicPath} (${response.status}).`);
    return Buffer.from(await response.arrayBuffer());
  }
}

const pngDataUri = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

const loadFonts = once(async () => {
  const [regular, bold] = await Promise.all([
    publicFile(path.join(process.cwd(), 'public/fonts/LiberationSans-Regular.ttf'), '/fonts/LiberationSans-Regular.ttf'),
    publicFile(path.join(process.cwd(), 'public/fonts/LiberationSans-Bold.ttf'), '/fonts/LiberationSans-Bold.ttf'),
  ]);
  return [
    { name: FONT, data: regular, weight: 400 as const, style: 'normal' as const },
    { name: FONT, data: bold, weight: 700 as const, style: 'normal' as const },
  ];
});

/** The default photo: the profile icon in silver. */
const loadDefaultPhoto = once(async () => {
  const icon = await publicFile(path.join(process.cwd(), 'public/images/icons/profile.png'), '/images/icons/profile.png');
  const { data: alpha, info } = await sharp(icon).resize(PHOTO_PIXELS, PHOTO_PIXELS).ensureAlpha()
    .extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const tinted = await sharp({ create: { width: info.width, height: info.height, channels: 3, background: SILVER } })
    .joinChannel(alpha, { raw: { width: info.width, height: info.height, channels: 1 } })
    .png().toBuffer();
  return pngDataUri(tinted);
});

async function savedPhoto(found: FoundAgentProfile): Promise<Buffer | null> {
  if (found.kind === 'user') return readAgentAvatar(found.profile);
  const { avatarUrl } = found.profile;
  if (!avatarUrl || !PREVIEW_PHOTO.test(avatarUrl)) return null;
  return publicFile(path.join(process.cwd(), 'public/images/home/agent-preview', path.basename(avatarUrl)), avatarUrl);
}

/** Satori can't draw WebP, so photos are redrawn as PNG; any failure shows the default photo. */
async function photoSource(found: FoundAgentProfile): Promise<string> {
  try {
    const saved = await savedPhoto(found);
    if (saved) {
      return pngDataUri(await sharp(saved).resize(PHOTO_PIXELS, PHOTO_PIXELS, { fit: 'cover' }).png().toBuffer());
    }
  } catch {}
  return loadDefaultPhoto();
}

/** Up to 40 characters stay beside the photo: long names step down and wrap onto a second line. */
function nameSize(name: string) {
  const length = [...name].length;
  return length <= 14 ? 72 : length <= 19 ? 58 : length <= 24 ? 48 : 40;
}

function Card({ card, photo }: { card: ShareCard; photo: string }) {
  const size = nameSize(card.name);
  return (
    <div style={{
      display: 'flex', alignItems: 'center', width: '100%', height: '100%', padding: '0 96px',
      background: '#fff', fontFamily: FONT,
    }}>
      <div style={{
        display: 'flex', flexShrink: 0, width: PHOTO, height: PHOTO, borderRadius: '50%',
        border: `${RING}px solid #000`, overflow: 'hidden', background: '#fff',
      }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- drawn into the PNG, never sent to a browser */}
        <img src={photo} alt="" width={PHOTO - RING * 2} height={PHOTO - RING * 2}
          style={{ borderRadius: '50%', objectFit: 'cover' }} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, marginLeft: 64 }}>
        <div style={{
          display: 'flex', fontSize: size, fontWeight: 700, lineHeight: 1.1, letterSpacing: -Math.round(size / 36),
          color: INK, wordBreak: 'break-word',
        }}>
          {card.name}
        </div>
        {card.result && (
          <div style={{
            display: 'flex', justifyContent: 'center', marginTop: 26, padding: '26px 32px', borderRadius: 22,
            border: `2px solid ${SILVER}`, background: '#f2f2f2',
          }}>
            <div style={{ display: 'flex', alignItems: 'baseline', fontSize: 52, color: MUTED }}>
              <span style={{ marginRight: 15 }}>{card.result.label}</span>
              <span style={{ fontWeight: 700, letterSpacing: -1, color: RESULT_COLORS[card.result.direction] }}>
                {card.result.amount}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export async function GET(request: Request, { params }: Params) {
  const found = await findAgentProfile(params.agentName);
  if (!found) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const [card, fonts, photo] = await Promise.all([readShareCard(found), loadFonts(), photoSource(found)]);
  const image = new ImageResponse(<Card card={card} photo={photo} />, { ...SHARE_CARD_SIZE, fonts });
  // A versioned link always draws the same card; anything else is today's card and isn't cached.
  const current = new URL(request.url).searchParams.get('v') === card.version;
  image.headers.set('cache-control', current ? 'public, max-age=86400, immutable' : 'no-store');
  return image;
}

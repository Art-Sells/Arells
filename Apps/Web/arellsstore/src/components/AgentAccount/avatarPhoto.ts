// Keep headroom under the avatar API body limit (base64 expands ~4/3).
const MAX_UPLOAD_BYTES = 40_000;
const MAX_SELECTION_BYTES = 25 * 1024 * 1024;
export const AVATAR_ACCEPT = 'image/*,.heic,.heif';

function decodeWithImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Couldn’t read this photo.')); };
    image.src = url;
  });
}

async function decode(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file); } catch { /* Safari may support it via <img>. */ }
  }
  return decodeWithImage(file);
}

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(new Error('Couldn’t read this photo.'));
    reader.readAsDataURL(blob);
  });
}

export async function makeAvatarUpload(file: File): Promise<string> {
  if (!file.size || file.size > MAX_SELECTION_BYTES) throw new Error('Choose a photo under 25 MB.');
  // Copy iOS file input data before clearing the field.
  const copy = new Blob([await file.arrayBuffer()], { type: file.type });
  let photo: ImageBitmap | HTMLImageElement;
  try {
    photo = await decode(copy);
  } catch {
    if (!/hei[cf]/i.test(`${file.type} ${file.name}`)) throw new Error('Couldn’t read this photo. Try a JPEG or PNG.');
    try {
      const heic2any = (await import('heic2any')).default;
      const converted = await heic2any({ blob: copy, toType: 'image/jpeg', quality: 0.9 });
      photo = await decode(Array.isArray(converted) ? converted[0] : converted);
    } catch {
      throw new Error('Couldn’t read this HEIC photo. Try a JPEG or PNG.');
    }
  }

  try {
    const width = 'naturalWidth' in photo ? photo.naturalWidth : photo.width;
    const height = 'naturalHeight' in photo ? photo.naturalHeight : photo.height;
    const sourceEdge = Math.min(width, height);
    if (!sourceEdge) throw new Error('Couldn’t read this photo.');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Couldn’t process this photo.');
    const supportsWebp = canvas.toDataURL('image/webp').startsWith('data:image/webp');
    const type = supportsWebp ? 'image/webp' : 'image/jpeg';
    for (const [size, quality] of [
      [512, 0.86], [448, 0.8], [384, 0.74], [320, 0.68], [256, 0.62], [192, 0.54], [128, 0.46],
    ]) {
      const edge = Math.min(size, sourceEdge);
      canvas.width = canvas.height = edge;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, edge, edge);
      context.drawImage(photo, (width - sourceEdge) / 2, (height - sourceEdge) / 2,
        sourceEdge, sourceEdge, 0, 0, edge, edge);
      const blob = await encode(canvas, type, quality);
      if (blob?.size && blob.size <= MAX_UPLOAD_BYTES) return base64(blob);
    }
  } finally {
    if ('close' in photo) photo.close();
  }
  throw new Error('Couldn’t compress this photo. Try a smaller image.');
}

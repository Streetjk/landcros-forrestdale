// Client-side optimisation keeps original device photos off the network.
// The high-detail photo retains >4x the previous 1920px image's pixels for a
// sufficiently detailed source. Its preview is stored separately in Storage.
export const PHOTO_MAX_SOURCE_BYTES = 15_000_000;
export const PHOTO_MAX_PIXELS = 45_000_000;
export const PHOTO_FULL_TARGET_BYTES = 4_500_000;
export const PHOTO_THUMB_TARGET_BYTES = 900_000;

function canvasFor(bitmap, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not prepare photo.');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function encode(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not encode photo.')),
      type, quality);
  });
}

async function encodeWithinLimit(bitmap, sides, qualities, limit, preferredType) {
  let type = preferredType;
  const attempted = new Set();
  for (const side of sides) {
    const effectiveSide=Math.min(side,Math.max(bitmap.width,bitmap.height));
    if(attempted.has(effectiveSide))continue;
    attempted.add(effectiveSide);
    const canvas = canvasFor(bitmap, side);
    for (const quality of qualities) {
      let blob = await encode(canvas, type, quality);
      // A few browsers silently fall back to PNG for unsupported WebP.
      // JPEG is the compatibility format; never upload an unexpected type.
      if (blob.type !== type && type === 'image/webp') {
        type = 'image/jpeg';
        blob = await encode(canvas, type, quality);
      }
      if (blob.type !== type) throw new Error('This browser cannot encode the photo.');
      if (blob.size <= limit) return blob;
    }
  }
  throw new Error('Photo is still too large after resizing.');
}

function blobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read optimised photo.'));
    reader.readAsDataURL(blob);
  });
}

export async function optimiseScenePhoto(file) {
  if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
      || file.size > PHOTO_MAX_SOURCE_BYTES) {
    throw new Error('Choose a JPEG, PNG or WebP image up to 15 MB.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height ||
        bitmap.width * bitmap.height > PHOTO_MAX_PIXELS) {
      throw new Error('Image dimensions are too large.');
    }
    // Do not enlarge small originals. A typical 4000x3000 camera photo now
    // retains 12 MP instead of the previous 2.76 MP (4.34x as many pixels).
    const full = await encodeWithinLimit(bitmap,
      [4096, 3840, 3456, 3072, 2560, 2048, 1920],
      [0.94, 0.92, 0.90, 0.87], PHOTO_FULL_TARGET_BYTES, 'image/webp');
    // Use the same MIME type/extension for both variants. Unsupported WebP
    // browsers fall back to JPEG while keeping the same private gallery API.
    // Downsample from the original, not the already-compressed full image.
    // Keep detail at normal desktop and high-DPI mobile preview sizes.
    const candidate = await encodeWithinLimit(bitmap, [2048, 1920, 1600, 1280, 1024, 800, 640, 480],
      [0.98, 0.96, 0.94, 0.92, 0.90], PHOTO_THUMB_TARGET_BYTES, full.type);
    // A small source can already be more efficient than a separate preview.
    const thumb = candidate.size < full.size ? candidate : null;
    return {
      dataUrl: await blobAsDataUrl(full),
      thumbnailDataUrl: thumb ? await blobAsDataUrl(thumb) : null,
      fullBytes: full.size,
      thumbnailBytes: thumb?.size || 0,
    };
  } finally {
    bitmap.close?.();
  }
}

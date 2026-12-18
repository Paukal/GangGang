/** A photo shrunk for chat: longest side at most `maxSide`, WebP (JPEG on Safari). */
export interface ShrunkPhoto {
  blob: Blob;
  width: number;
  height: number;
  ext: 'webp' | 'jpg';
}

export async function shrinkPhoto(
  file: File,
  maxSide = 1600,
  quality = 0.82,
): Promise<ShrunkPhoto> {
  if (!file.type.startsWith('image/')) throw new Error('Please choose a photo.');
  // Respects the camera's EXIF rotation.
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Photos are not supported on this device.');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const encode = (type: string) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    let blob = await encode('image/webp');
    let ext: ShrunkPhoto['ext'] = 'webp';
    if (blob?.type !== 'image/webp') {
      blob = await encode('image/jpeg');
      ext = 'jpg';
    }
    if (!blob) throw new Error('Could not process the photo.');
    return { blob, width, height, ext };
  } finally {
    bitmap.close();
  }
}

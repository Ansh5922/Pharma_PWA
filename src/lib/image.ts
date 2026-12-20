/**
 * Shrinks a photo for storage as evidence (kept in the database and in backups): JPEG, longest
 * side ≤ 2400 px. Keeps the original if it is already small or the browser cannot re-encode.
 */
export async function compressForEvidence(blob: Blob, maxSide = 2400, quality = 0.85): Promise<Blob> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return blob;
  try {
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    if (scale === 1 && blob.size < 1_500_000 && /jpeg|png|webp/.test(blob.type)) {
      bmp.close();
      return blob;
    }
    const c = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return await c.convertToBlob({ type: 'image/jpeg', quality });
  } catch {
    return blob;
  }
}

/** Object URL for stored evidence bytes (caller revokes). */
export function evidenceUrl(e: { mime: string; bytes: Uint8Array }): string {
  return URL.createObjectURL(new Blob([e.bytes as BlobPart], { type: e.mime }));
}

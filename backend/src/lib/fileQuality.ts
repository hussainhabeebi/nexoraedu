/**
 * "Missing or unreadable documents" (client document §4, Administration) without sending any document anywhere:
 * simple checks on the file itself — image size in pixels, file size, password-protected or cut-off PDFs.
 * A flag means "look at this one"; staff still verify every document.
 */
import { prisma } from './prisma';

export type FileQuality = { width: number | null; height: number | null; flags: string[] };

const MIN_SIDE = 600; // pixels on the shorter side; phone photos are far above this
const MIN_IMAGE_BYTES = 25 * 1024;

/** Width and height of a PNG, JPEG or WEBP from its header (bounded scan; null when unknown). */
export function imageSize(b: Buffer, mime: string): { width: number; height: number } | null {
  try {
    if (mime === 'image/png' && b.length >= 24) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (mime === 'image/webp' && b.length >= 30) {
      const kind = b.subarray(12, 16).toString('latin1');
      if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') { const b0 = b[21], b1 = b[22], b2 = b[23], b3 = b[24]; return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) }; }
      if (kind === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      return null;
    }
    if (mime === 'image/jpeg') {
      let i = 2;
      const end = Math.min(b.length, 4 * 1024 * 1024);
      for (let n = 0; n < 500 && i + 9 < end; n++) {
        if (b[i] !== 0xff) return null;
        const m = b[i + 1];
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function checkFileQuality(b: Buffer, mime: string): FileQuality {
  const flags: string[] = [];
  if (mime === 'application/pdf') {
    if (b.length < 2048) flags.push('Very small PDF — it may be empty');
    const head = b.subarray(0, Math.min(b.length, 2 * 1024 * 1024)).toString('latin1');
    if (head.includes('/Encrypt')) flags.push('Password-protected PDF — it may not open');
    if (!b.subarray(Math.max(0, b.length - 2048)).toString('latin1').includes('%%EOF')) flags.push('The PDF looks cut off — it may not open fully');
    return { width: null, height: null, flags };
  }
  const size = imageSize(b, mime);
  if (!size || !size.width || !size.height) flags.push('Could not read the image size — check that it opens');
  else if (Math.min(size.width, size.height) < MIN_SIDE) flags.push(`Low resolution (${size.width}×${size.height}) — text may be hard to read`);
  if (b.length < MIN_IMAGE_BYTES) flags.push('Very small image file — it may be blurred');
  return { width: size?.width ?? null, height: size?.height ?? null, flags };
}

/** Records the check for a stored file (never throws: a failed check must not fail an upload). */
export async function recordFileCheck(storageName: string, b: Buffer, mime: string) {
  try {
    const q = checkFileQuality(b, mime);
    await prisma.fileCheck.upsert({ where: { storageName }, create: { storageName, mimeType: mime, size: b.length, width: q.width, height: q.height, flags: q.flags }, update: { size: b.length, width: q.width, height: q.height, flags: q.flags, checkedAt: new Date() } });
    return q;
  } catch (e) {
    console.error('[file-check]', e);
    return null;
  }
}

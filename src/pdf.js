/**
 * Zero-Dependency PDF 1.4 Writer for A4 Landscape Certificates.
 * Wraps a high-DPI JPEG image buffer into a valid, standards-compliant A4 landscape PDF
 * (297mm x 210mm = 841.89 x 595.28 pt) with exact xref byte offsets.
 */

const A4_LANDSCAPE_W = 841.89;
const A4_LANDSCAPE_H = 595.28;

/**
 * Parse pixel width & height from a JPEG buffer (SOF0/SOF1/SOF2 markers).
 */
function parseJpegDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('Ongeldige JPEG-afbeelding voor PDF.');
  }

  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset += 1;

    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    // SOF0 (0xC0), SOF1 (0xC1), SOF2 (0xC2)
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { width, height };
    }

    offset += segLen;
  }

  throw new Error('Kon JPEG-afmetingen niet lezen.');
}

function escapePdfStr(str) {
  return String(str ?? '')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Build a complete A4 landscape PDF Buffer from a JPEG Buffer.
 */
function buildA4LandscapePdfFromJpeg(jpegBuf, { title = 'Hike Certificaat' } = {}) {
  const { width, height } = parseJpegDimensions(jpegBuf);

  const chunks = [];
  let bytePos = 0;
  const offsets = [0]; // obj 0 free entry

  const pushBuf = (b) => {
    chunks.push(b);
    bytePos += b.length;
  };
  const pushStr = (s) => pushBuf(Buffer.from(s, 'latin1'));

  // PDF Header (with binary comment line per spec)
  pushBuf(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // 1: Catalog
  offsets.push(bytePos);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  offsets.push(bytePos);
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // 3: Page (A4 Landscape)
  offsets.push(bytePos);
  pushStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_LANDSCAPE_W} ${A4_LANDSCAPE_H}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`
  );

  // 4: Image XObject (DCTDecode = native JPEG)
  offsets.push(bytePos);
  pushStr(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBuf.length} >>\nstream\n`
  );
  pushBuf(jpegBuf);
  pushStr('\nendstream\nendobj\n');

  // 5: Content stream placing image full-bleed onto A4 landscape
  const contentStream = `q\n${A4_LANDSCAPE_W} 0 0 ${A4_LANDSCAPE_H} 0 0 cm\n/Im0 Do\nQ\n`;
  offsets.push(bytePos);
  pushStr(`5 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'latin1')} >>\nstream\n${contentStream}endstream\nendobj\n`);

  // 6: Document Info
  offsets.push(bytePos);
  pushStr(
    `6 0 obj\n<< /Title (${escapePdfStr(title)}) /Creator (RespawnRadar - Scout Hike Tracker) ` +
      `/Producer (RespawnRadar PDF) >>\nendobj\n`
  );

  // Cross-reference table
  const xrefPos = bytePos;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  // Trailer
  pushStr(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  );

  return Buffer.concat(chunks);
}

/**
 * Sanitize a string for safe cross-platform filenames (Windows & macOS).
 */
function sanitizeFilename(str) {
  return String(str || 'certificaat')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'certificaat';
}

module.exports = {
  buildA4LandscapePdfFromJpeg,
  parseJpegDimensions,
  sanitizeFilename,
};

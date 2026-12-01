/**
 * 从图片字节流头部读取像素尺寸，用于在多个封面候选之间"按清晰度择优"，
 * 以及在界面上如实展示分辨率。
 *
 * 只解析头部，不做解码，成本可忽略。
 */

export interface ImageDimensions {
  width: number;
  height: number;
}

function u16be(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function u16le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset + 1] << 8) | bytes[offset];
}

function u32be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function isPng(bytes: Uint8Array): boolean {
  return (
    bytes.length > 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function isGif(bytes: Uint8Array): boolean {
  return bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
}

/** JPEG：从 SOI 开始逐段扫描，直到遇到 SOF0/1/2 帧头 */
function jpegSize(bytes: Uint8Array): ImageDimensions | null {
  let p = 2;
  while (p + 9 < bytes.length) {
    if (bytes[p] !== 0xff) {
      p++;
      continue;
    }
    const marker = bytes[p + 1];

    // 独立标记（无长度字段）
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2;
      continue;
    }
    // EOI / SOS 之后不会再有 SOF
    if (marker === 0xd9 || marker === 0xda) return null;

    const length = u16be(bytes, p + 2);
    if (length < 2) return null;

    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      const height = u16be(bytes, p + 5);
      const width = u16be(bytes, p + 7);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    p += 2 + length;
  }
  return null;
}

export function probeImageSize(bytes: Uint8Array): ImageDimensions | null {
  if (!bytes || bytes.length < 10) return null;

  if (isPng(bytes)) {
    const width = u32be(bytes, 16);
    const height = u32be(bytes, 20);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return jpegSize(bytes);
  }

  if (isGif(bytes)) {
    return { width: u16le(bytes, 6), height: u16le(bytes, 8) };
  }

  // WebP（VP8X / VP8L）：可选支持，失败时返回 null 不影响主流程
  if (bytes.length > 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      const width = 1 + ((bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) & 0xffffff);
      const height = 1 + ((bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) & 0xffffff);
      if (width > 0 && height > 0) return { width, height };
    }
  }

  return null;
}

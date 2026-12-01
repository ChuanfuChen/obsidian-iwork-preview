/**
 * 轻量 ZIP 读取器。
 *
 * iWork 文档（.pages / .numbers / .key）本质上是 ZIP 容器，但内部条目可能同时
 * 使用 stored(0) 与 deflate(8)，也可能出现 ZIP64 扩展字段。fflate 的 unzipSync
 * 对流式 filter 命中的非 deflate 条目会抛错，因此这里自行解析中央目录，
 * 只把 deflate 负载交给 fflate.inflateSync 处理，stored 条目直接切片拷贝。
 */

import { inflateSync } from "fflate";

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export interface ZipEntry {
  /** 容器内路径（以 / 分隔） */
  path: string;
  /** 压缩方式：0 = stored, 8 = deflate */
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  flags: number;
}

export interface ZipArchive {
  entries: ZipEntry[];
  /** 按 "路径小写" 建立的索引，便于忽略大小写查找 */
  readonly raw: Uint8Array;
  find(path: string): ZipEntry | undefined;
  read(entry: ZipEntry): Uint8Array | null;
}

function u16(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8)) >>> 0;
}

function u32(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function u64(b: Uint8Array, o: number): number {
  // 2^53 以内足够表达实际文件尺寸
  return u32(b, o) + u32(b, o + 4) * 0x100000000;
}

/** 解析 ZIP64 扩展字段（id = 0x0001），返回其中出现的数值序列 */
function readZip64Extra(extra: Uint8Array, needUncomp: boolean, needComp: boolean, needOffset: boolean): number[] {
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = u16(extra, p);
    const size = u16(extra, p + 2);
    const body = extra.subarray(p + 4, p + 4 + size);
    if (id === 0x0001) {
      const values: number[] = [];
      let q = 0;
      if (needUncomp && q + 8 <= body.length) {
        values.push(u64(body, q));
        q += 8;
      }
      if (needComp && q + 8 <= body.length) {
        values.push(u64(body, q));
        q += 8;
      }
      if (needOffset && q + 8 <= body.length) {
        values.push(u64(body, q));
      }
      return values;
    }
    p += 4 + size;
  }
  return [];
}

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder("utf-8").decode(bytes);
  // 非 UTF-8 标记的条目多见于旧版工具，iWork 内部路径均为 ASCII，直接按 latin1 近似
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** 从文件尾部定位 EOCD 记录 */
function findEocd(bytes: Uint8Array): number {
  const maxScan = Math.min(bytes.length, 0xffff + 22);
  for (let i = bytes.length - 22; i >= bytes.length - maxScan; i--) {
    if (u32(bytes, i) === SIG_EOCD) return i;
  }
  return -1;
}

/**
 * 打开一个 ZIP 容器。输入非法或找不到中央目录时返回 null。
 * 仅解析目录结构，不预先解压任何条目。
 */
export function openZip(raw: Uint8Array): ZipArchive | null {
  if (raw.length < 22) return null;
  const eocd = findEocd(raw);
  if (eocd < 0) return null;

  const totalEntries = u16(raw, eocd + 10);
  let cdOffset = u32(raw, eocd + 16);
  let cdSize = u32(raw, eocd + 12);

  // ZIP64：EOCD 中的目录偏移/大小被写成 0xFFFFFFFF 时，真实值在 ZIP64 EOCD 中
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    const locator = eocd - 20;
    if (locator >= 0 && u32(raw, locator) === 0x07064b50) {
      const zip64EocdOffset = u64(raw, locator + 8);
      if (u32(raw, zip64EocdOffset) === 0x06064b50) {
        cdSize = u64(raw, zip64EocdOffset + 40);
        cdOffset = u64(raw, zip64EocdOffset + 48);
      }
    }
  }

  if (cdOffset <= 0 || cdOffset >= raw.length) return null;

  const entries: ZipEntry[] = [];
  const index = new Map<string, ZipEntry>();
  let p = cdOffset;

  while (p + 46 <= raw.length && u32(raw, p) === SIG_CENTRAL) {
    const flags = u16(raw, p + 8);
    const method = u16(raw, p + 10);
    let compressedSize = u32(raw, p + 20);
    let uncompressedSize = u32(raw, p + 24);
    const nameLen = u16(raw, p + 28);
    const extraLen = u16(raw, p + 30);
    const commentLen = u16(raw, p + 32);
    let localHeaderOffset = u32(raw, p + 42);

    const nameBytes = raw.subarray(p + 46, p + 46 + nameLen);
    const extra = raw.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    const path = decodeName(nameBytes, (flags & 0x800) !== 0);

    const needUncomp = uncompressedSize === 0xffffffff;
    const needComp = compressedSize === 0xffffffff;
    const needOffset = localHeaderOffset === 0xffffffff;
    if ((needUncomp || needComp || needOffset) && extra.length > 0) {
      const values = readZip64Extra(extra, needUncomp, needComp, needOffset);
      let k = 0;
      if (needUncomp && values[k] !== undefined) uncompressedSize = values[k++];
      if (needComp && values[k] !== undefined) compressedSize = values[k++];
      if (needOffset && values[k] !== undefined) localHeaderOffset = values[k++];
    }

    const entry: ZipEntry = {
      path,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      flags,
    };

    if (path && !path.endsWith("/")) {
      entries.push(entry);
      index.set(path.toLowerCase(), entry);
    }

    p += 46 + nameLen + extraLen + commentLen;
  }

  if (entries.length === 0) return null;

  const archive: ZipArchive = {
    entries,
    raw,
    find(path: string) {
      return index.get(path.toLowerCase());
    },
    read(entry: ZipEntry): Uint8Array | null {
      const lh = entry.localHeaderOffset;
      if (lh + 30 > raw.length || u32(raw, lh) !== SIG_LOCAL) return null;
      const nameLen = u16(raw, lh + 26);
      const extraLen = u16(raw, lh + 28);
      const start = lh + 30 + nameLen + extraLen;
      const end = start + entry.compressedSize;
      if (start < 0 || end > raw.length) return null;
      const payload = raw.subarray(start, end);

      if (entry.method === 0) return payload.slice();
      if (entry.method !== 8) return null;

      try {
        if (entry.uncompressedSize > 0 && entry.uncompressedSize < 512 * 1024 * 1024) {
          return inflateSync(payload, { out: new Uint8Array(entry.uncompressedSize) });
        }
        return inflateSync(payload);
      } catch {
        return null;
      }
    },
  };

  return archive;
}

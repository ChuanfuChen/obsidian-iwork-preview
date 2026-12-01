/**
 * iWork 文档（Pages / Numbers / Keynote）容器解析。
 *
 * 原理：.pages / .numbers / .key 都是 ZIP 容器，Apple 会在容器根层写入
 * 封面预览图（preview.jpg）与 QuickLook 缩略图，文档正文则是 Index.zip /
 * Index/Document.iwa（iWork 2013+ 的 IWA + Snappy + protobuf 私有格式）。
 * 正文格式解析成本极高且随版本变动，而封面预览图足以支撑"在 Obsidian 里
 * 直接看到文档长什么样"的核心需求，因此这里聚焦容器元数据与媒体资源。
 *
 * 本模块不依赖 Obsidian API，便于在 Node 中直接单元测试。
 */

import { probeImageSize } from "./imagesize";

export { probeImageSize } from "./imagesize";
export type { ImageDimensions } from "./imagesize";
import { openZip, ZipArchive, ZipEntry } from "./zip";

export type IworkKind = "pages" | "numbers" | "keynote" | "unknown";
export type IworkContainer = "iwork-2013" | "iwork-09" | "unknown";

export interface IworkAsset {
  path: string;
  bytes: Uint8Array;
  mime: string;
  size: number;
  /** 浏览器能否直接解码（heic/tiff 通常不行） */
  decodable: boolean;
  /** 像素尺寸（仅能解析头部时提供；用于择优与界面展示） */
  width?: number;
  height?: number;
}

/** 封面候选的尺寸清点，用于诊断"容器里到底有没有更大的图" */
export interface PreviewCandidateInfo {
  path: string;
  size: number;
  width?: number;
  height?: number;
  chosen: boolean;
}

export interface IworkAnalysis {
  ok: boolean;
  error?: string;
  kind: IworkKind;
  container: IworkContainer;
  entryCount: number;
  /** 容器内所有条目未压缩总大小（来自中央目录元信息） */
  uncompressedTotal: number;
  preview: IworkAsset | null;
  /** 所有封面候选及其像素尺寸（诊断用，全部解压后测量） */
  previewCandidates: PreviewCandidateInfo[];
  /** 仅当没有位图封面时启用的矢量封面 */
  previewPdf: Uint8Array | null;
  /** 容器内是否存在可用于"全文 PDF 视图"的预览 PDF（不读取内容） */
  pdfPath: string | null;
  media: IworkAsset[];
  mediaCount: number;
  mediaTotalBytes: number;
  /** 供"容器结构"降级视图展示的条目样本 */
  structure: Array<{ path: string; size: number }>;
}

export interface AnalyzeOptions {
  /** 单个条目允许解压的上限（字节） */
  maxFileBytes?: number;
  /** 内嵌媒体解压总预算（字节） */
  maxTotalBytes?: number;
  /** 是否加载内嵌媒体 */
  loadMedia?: boolean;
  /** 最多加载多少张内嵌媒体 */
  maxMediaCount?: number;
}

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif"]);
const DECODABLE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp"]);

const KIND_BY_EXT: Record<string, IworkKind> = {
  pages: "pages",
  numbers: "numbers",
  key: "keynote",
  keynote: "keynote",
};

export const IWORK_EXTENSIONS = ["pages", "numbers", "key", "keynote"];

export function kindFromPath(path: string): IworkKind {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return KIND_BY_EXT[ext] ?? "unknown";
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

function baseName(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

export function mimeOf(path: string): string {
  const ext = extOf(baseName(path));
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "tif":
    case "tiff":
      return "image/tiff";
    case "heic":
    case "heif":
      return "image/heic";
    case "pdf":
      return "application/pdf";
    default:
      return "application/octet-stream";
  }
}

/** 封面候选优先级，数值越大越优先；-1 表示不是封面候选 */
function previewScore(path: string): number {
  const lower = path.toLowerCase();
  const name = baseName(lower);
  if (!IMAGE_EXT.has(extOf(name))) return -1;

  if (/^preview-micro\.(jpe?g|png)$/.test(name)) return 8;
  if (/^preview\.(jpe?g)$/.test(name)) return 100;
  if (/^preview\.png$/.test(name)) return 96;
  if (lower === "quicklook/thumbnail.jpg" || name === "thumbnail.jpg") return 90;
  if (lower === "quicklook/thumbnail.png" || name === "thumbnail.png") return 86;
  if (lower === "quicklook/thumbnail.tiff" || lower === "quicklook/thumbnail.tif") return 52;
  if (/^preview[-_.]/.test(name)) return 60;
  if (name.includes("preview")) return 45;
  return -1;
}

function pdfScore(path: string): number {
  const lower = path.toLowerCase();
  const name = baseName(lower);
  if (name === "preview.pdf") return 100;
  if (lower.startsWith("quicklook/") && extOf(name) === "pdf") return 60;
  return -1;
}

function looksLikeMedia(path: string): boolean {
  const lower = path.toLowerCase();
  const name = baseName(lower);
  if (lower.startsWith("quicklook/")) return false;
  if (name.startsWith("preview")) return false;
  if (name === "thumbnail.jpg" || name === "thumbnail.png") return false;
  return IMAGE_EXT.has(extOf(name));
}

function makeAsset(entry: ZipEntry, bytes: Uint8Array): IworkAsset {
  const ext = extOf(entry.path);
  const decodable = DECODABLE_EXT.has(ext);
  const dims = decodable ? probeImageSize(bytes) : null;
  return {
    path: entry.path,
    bytes,
    mime: mimeOf(entry.path),
    size: bytes.length,
    decodable,
    width: dims ? dims.width : undefined,
    height: dims ? dims.height : undefined,
  };
}

function detectContainer(archive: ZipArchive): IworkContainer {
  const hasIndexZip = archive.entries.some((e) => baseName(e.path.toLowerCase()) === "index.zip");
  const hasLegacyIndex = archive.entries.some((e) => {
    const n = baseName(e.path.toLowerCase());
    return n === "index.xml" || n === "index.xml.gz";
  });
  if (hasIndexZip) return "iwork-2013";
  if (hasLegacyIndex) return "iwork-09";
  if (archive.entries.some((e) => e.path.toLowerCase().endsWith(".iwa"))) return "iwork-2013";
  return "unknown";
}

/**
 * 解析一个 iWork 容器。
 * 输入可以是任意 Uint8Array；非 ZIP 数据会返回 ok:false 并给出原因。
 */
export function analyzeIwork(bytes: Uint8Array, options: AnalyzeOptions = {}): IworkAnalysis {
  const maxFileBytes = options.maxFileBytes ?? 48 * 1024 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 96 * 1024 * 1024;
  const loadMedia = options.loadMedia ?? true;
  const maxMediaCount = options.maxMediaCount ?? 60;

  const empty: IworkAnalysis = {
    ok: false,
    kind: "unknown",
    container: "unknown",
    entryCount: 0,
    uncompressedTotal: 0,
    preview: null,
    previewCandidates: [],
    previewPdf: null,
    pdfPath: null,
    media: [],
    mediaCount: 0,
    mediaTotalBytes: 0,
    structure: [],
  };

  const archive = openZip(bytes);
  if (!archive) {
    return { ...empty, error: "无法识别的 ZIP 容器：文件可能已损坏，或不是 iWork 文档" };
  }

  const entries = archive.entries;
  const uncompressedTotal = entries.reduce((sum, e) => sum + (e.uncompressedSize || 0), 0);
  const container = detectContainer(archive);

  // ---- 封面预览：按优先级从高到低尝试，取第一个能成功解压的 ----
  let preview: IworkAsset | null = null;
  const previewCandidates = entries
    .map((e) => ({ e, score: previewScore(e.path) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);

  // 「按像素面积择优」：逐个量出所有封面候选的尺寸，取最大的一张
  let budget = maxTotalBytes;
  let bestArea = 0;
  const scannedCandidates: PreviewCandidateInfo[] = [];
  let scanBytes = 0;
  const scanByteLimit = 16 * 1024 * 1024;

  for (const candidate of previewCandidates) {
    if (scannedCandidates.length >= 8 || scanBytes > scanByteLimit) break;
    const size = candidate.e.uncompressedSize;
    if (size > maxFileBytes * 2) continue;
    const data = archive.read(candidate.e);
    if (!data || data.length === 0) continue;
    if (data.length > maxFileBytes) continue;

    scanBytes += data.length;
    budget -= data.length;
    const asset = makeAsset(candidate.e, data);
    const area = (asset.width ?? 0) * (asset.height ?? 0);
    if (!preview || area > bestArea) {
      preview = asset;
      bestArea = area;
    }
    scannedCandidates.push({
      path: asset.path,
      size: asset.size,
      width: asset.width,
      height: asset.height,
      chosen: false,
    });
  }

  for (const info of scannedCandidates) {
    if (preview && info.path === preview.path) info.chosen = true;
  }

  // ---- 矢量预览：既作为无位图封面时的兜底，也用于按需加载的全文 PDF 视图 ----
  const pdfCandidates = entries
    .map((e) => ({ e, score: pdfScore(e.path) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
  const pdfEntry: ZipEntry | null = pdfCandidates.length > 0 ? pdfCandidates[0].e : null;

  let previewPdf: Uint8Array | null = null;
  if (!preview && pdfEntry && pdfEntry.uncompressedSize <= maxFileBytes * 2) {
    const data = archive.read(pdfEntry);
    if (data && data.length > 0 && data.length <= maxFileBytes * 2) previewPdf = data;
  }

  // ---- 内嵌媒体 ----
  const mediaEntries = entries.filter((e) => looksLikeMedia(e.path));
  const mediaTotalBytes = mediaEntries.reduce((sum, e) => sum + (e.uncompressedSize || 0), 0);
  const media: IworkAsset[] = [];

  if (loadMedia) {
    const sorted = mediaEntries
      .filter((e) => e.uncompressedSize > 0 && e.uncompressedSize <= maxFileBytes)
      .sort((a, b) => b.uncompressedSize - a.uncompressedSize)
      .slice(0, Math.max(0, maxMediaCount));
    for (const entry of sorted) {
      if (budget <= 0) break;
      const data = archive.read(entry);
      if (!data || data.length === 0) continue;
      if (data.length > maxFileBytes) continue;
      const asset = makeAsset(entry, data);
      media.push(asset);
      budget -= data.length;
    }
  }

  const structure = entries
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, 60)
    .map((e) => ({ path: e.path, size: e.uncompressedSize }));

  return {
    ok: true,
    kind: "unknown", // 由调用方按扩展名覆盖
    container,
    entryCount: entries.length,
    uncompressedTotal,
    preview,
    previewCandidates: scannedCandidates,
    previewPdf,
    pdfPath: pdfEntry ? pdfEntry.path : null,
    media,
    mediaCount: mediaEntries.length,
    mediaTotalBytes,
    structure,
  };
}

export interface ExtractedPdf {
  path: string;
  bytes: Uint8Array;
}

/**
 * 按需从容器中提取预览 PDF（iWork '09 的 QuickLook/Preview.pdf 通常是
 * 整篇文档的矢量渲染）。用于"PDF 全文视图"，避免每次打开都常驻大文件。
 */
export function extractPreviewPdf(bytes: Uint8Array, maxBytes = 128 * 1024 * 1024): ExtractedPdf | null {
  const archive = openZip(bytes);
  if (!archive) return null;
  const candidates = archive.entries
    .map((e) => ({ e, score: pdfScore(e.path) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
  for (const candidate of candidates) {
    if (candidate.e.uncompressedSize > maxBytes) continue;
    const data = archive.read(candidate.e);
    if (data && data.length > 0 && data.length <= maxBytes) {
      return { path: candidate.e.path, bytes: data };
    }
  }
  return null;
}

/** 在 Node 端复用同一套解析逻辑时使用 */
export function analyzeIworkFile(bytes: Uint8Array, kind: IworkKind, options?: AnalyzeOptions): IworkAnalysis {
  const result = analyzeIwork(bytes, options);
  return { ...result, kind };
}

import {
  App,
  FileView,
  Modal,
  Notice,
  TFile,
  Vault,
  WorkspaceLeaf,
  setIcon,
} from "obsidian";
import {
  analyzeIwork,
  extractPreviewPdf,
  IworkAnalysis,
  IworkAsset,
  IworkKind,
  kindFromPath,
} from "./iwork";
import type IworkPreviewPlugin from "./main";

export const VIEW_TYPE_IWORK = "iwork-preview-view";

const KIND_LABEL: Record<IworkKind, string> = {
  pages: "PAGES",
  numbers: "NUMBERS",
  keynote: "KEYNOTE",
  unknown: "IWORK",
};

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 10;
/** 「适应窗口」的放大上限，配合重采样避免把源图拉糊 */
const MAX_FIT_SCALE = 2;
/** 重采样长边上限 */
const MAX_ENHANCE_SIDE = 3000;
/** 锐化强度：只对亮度做 unsharp mask，文字边缘更硬挺 */
const SHARPEN_AMOUNT: Record<string, number> = {
  off: 0,
  light: 0.18,
  standard: 0.35,
  strong: 0.55,
};

/* ------------------------------------------------------------------ */
/* 工具函数                                                           */
/* ------------------------------------------------------------------ */

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let value = n;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

/** 保证拿到的是独占的 ArrayBuffer（避免 subarray 视图带来的偏移问题） */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer as ArrayBuffer;
  }
  return bytes.slice().buffer;
}

/**
 * 亮度通道 unsharp mask：先 1-2-1 分离卷积求模糊，再用原值减去模糊得到高频，
 * 按 amount 叠加回去。只处理亮度，避免彩色噪点被放大。
 */
function unsharpLuma(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number): void {
  if (amount <= 0) return;
  const total = w * h;
  if (total > 8000000) return;
  try {
    const raw = ctx.getImageData(0, 0, w, h);
    const s = raw.data;

    const luma = new Float32Array(total);
    for (let i = 0, p = 0; i < total; i++, p += 4) {
      luma[i] = 0.299 * s[p] + 0.587 * s[p + 1] + 0.114 * s[p + 2];
    }

    // 水平 1-2-1
    const hb = new Float32Array(total);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const l = x > 0 ? luma[i - 1] : luma[i];
        const r = x < w - 1 ? luma[i + 1] : luma[i];
        hb[i] = (l + 2 * luma[i] + r) * 0.25;
      }
    }

    // 垂直 1-2-1 并回写
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const up = y > 0 ? row - w : row;
      const dn = y < h - 1 ? row + w : row;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const blur = (hb[up + x] + 2 * hb[i] + hb[dn + x]) * 0.25;
        const d = amount * (luma[i] - blur);
        const p = i * 4;
        s[p] = s[p] + d;
        s[p + 1] = s[p + 1] + d;
        s[p + 2] = s[p + 2] + d;
      }
    }
    ctx.putImageData(raw, 0, 0);
  } catch {
    /* 环境不支持像素级操作时静默跳过，不影响显示 */
  }
}

/**
 * 高质量重采样：把封面预放大到最多 3×（长边上限 3000px），
 * 用 canvas 的高质量插值替代浏览器对 <img> 的直接拉伸，
 * 再轻微提一点对比度，放大后画面更"实"。
 * 返回 null 表示不适用（原图已足够大，或环境不支持 canvas）。
 */
function renderEnhanced(img: HTMLImageElement, sharpen: number, parent: HTMLElement): HTMLCanvasElement | null {
  try {
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (!natW || !natH) return null;

    const longSide = Math.max(natW, natH);
    const scale = Math.min(3, MAX_ENHANCE_SIDE / longSide);
    if (scale < 1.25) return null;

    const w = Math.round(natW * scale);
    const h = Math.round(natH * scale);

    const canvas = parent.createEl("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    try {
      ctx.filter = "contrast(1.04)";
    } catch {
      /* 旧内核不支持 filter，忽略 */
    }
    ctx.drawImage(img, 0, 0, w, h);
    unsharpLuma(ctx, w, h, sharpen);

    canvas.className = "iwork-img";
    canvas.style.width = `${natW}px`;
    canvas.style.height = `${natH}px`;
    return canvas;
  } catch {
    return null;
  }
}

function extOfPath(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "bin" : name.slice(dot + 1).toLowerCase();
}

/** 去掉文件名中不适合出现在 vault 路径里的字符 */
function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|#^[\]]/g, "_").trim().slice(0, 80) || "iwork";
}

async function ensureFolder(vault: Vault, path: string): Promise<void> {
  const parts = path.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (!vault.getAbstractFileByPath(current)) {
      try {
        await vault.createFolder(current);
      } catch {
        // 并发创建或已存在时忽略
      }
    }
  }
}

async function uniquePath(vault: Vault, dir: string, name: string): Promise<string> {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = `${dir}/${name}`;
  let i = 1;
  while (vault.getAbstractFileByPath(candidate)) {
    candidate = `${dir}/${stem}-${i}${ext}`;
    i++;
  }
  return candidate;
}

/* ------------------------------------------------------------------ */
/* 媒体大图弹窗                                                        */
/* ------------------------------------------------------------------ */

interface MediaActions {
  useAsPreview: () => void;
  exportOne: () => void;
}

class IworkMediaModal extends Modal {
  private url: string | null = null;

  constructor(
    app: App,
    private asset: IworkAsset,
    private actions: MediaActions
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.asset.path);
    const body = this.contentEl.createDiv({ cls: "iwork-modal-body" });

    if (this.asset.decodable) {
      const url = URL.createObjectURL(new Blob([toArrayBuffer(this.asset.bytes)], { type: this.asset.mime }));
      this.url = url;
      const img = body.createEl("img", { cls: "iwork-modal-img" });
      img.src = url;
      img.alt = this.asset.path;
    } else {
      body.createDiv({
        cls: "iwork-modal-unsupported",
        text: "该图片为 HEIC / TIFF 格式，Chromium 无法直接解码。可导出后使用系统看图工具打开。",
      });
    }

    const meta = this.contentEl.createDiv({ cls: "iwork-modal-meta" });
    meta.createEl("span", { text: `大小 ${formatBytes(this.asset.size)}` });
    meta.createEl("span", { text: `格式 ${this.asset.mime}` });

    const row = this.contentEl.createDiv({ cls: "iwork-modal-actions" });
    const exportBtn = row.createEl("button", { cls: "mod-cta", text: "导出此图" });
    exportBtn.addEventListener("click", () => {
      this.actions.exportOne();
      this.close();
    });
    const useBtn = row.createEl("button", { text: "在主视图显示" });
    useBtn.addEventListener("click", () => {
      this.actions.useAsPreview();
      this.close();
    });
    const closeBtn = row.createEl("button", { text: "关闭" });
    closeBtn.addEventListener("click", () => this.close());
  }

  onClose(): void {
    if (this.url) {
      URL.revokeObjectURL(this.url);
      this.url = null;
    }
    this.contentEl.empty();
  }
}

/* ------------------------------------------------------------------ */
/* 主视图                                                              */
/* ------------------------------------------------------------------ */

export class IworkView extends FileView {
  allowNoFile = true;
  navigation = true;

  private plugin: IworkPreviewPlugin;
  private currentFile: TFile | null = null;
  private analysis: IworkAnalysis | null = null;

  /** 同目录同名 PDF 的路径（存在时优先走矢量渲染） */
  private sidecarPdfPath: string | null = null;

  /** 供诊断命令读取当前文档的封面清点结果 */
  get documentInfo(): Record<string, unknown> | null {
    if (!this.analysis) return null;
    const a = this.analysis;
    return {
      文件: this.currentFile?.path ?? "（无）",
      封面路径: a.preview?.path ?? "（无位图封面）",
      封面分辨率: a.preview?.width && a.preview.height ? `${a.preview.width}×${a.preview.height}` : "（未知）",
      封面体积: a.preview?.size ?? 0,
      所有封面候选: a.previewCandidates,
      有矢量PDF: a.pdfPath ?? "（无）",
      内嵌媒体数: a.mediaCount,
    };
  }
  /** 用户从内嵌媒体里挑出来替代封面的图片 */
  private overridePreview: IworkAsset | null = null;

  private rootEl: HTMLElement | null = null;
  private stageEl: HTMLElement | null = null;
  private drawerEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private badgeEl: HTMLElement | null = null;
  private nameEl: HTMLElement | null = null;
  private zoomLabelEl: HTMLElement | null = null;
  private exportBtn: HTMLButtonElement | null = null;
  private mediaBtn: HTMLButtonElement | null = null;
  private pdfBtn: HTMLButtonElement | null = null;

  /** 承载图片或画布的图层，缩放与平移作用在这一层 */
  private layerEl: HTMLElement | null = null;
  private natW = 1;
  private natH = 1;
  private previewUrl: string | null = null;
  private mediaUrls: string[] = [];
  private pdfMode = false;
  private lastPdf: { path: string; bytes: Uint8Array } | null = null;

  private zoom = 1;
  private tx = 0;
  private ty = 0;
  private fitMode = true;
  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginX = 0;
  private dragOriginY = 0;

  constructor(leaf: WorkspaceLeaf, plugin: IworkPreviewPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_IWORK;
  }

  getDisplayText(): string {
    return this.currentFile ? this.currentFile.name : "iWork 预览";
  }

  /** 当前绑定的文件路径，供插件主入口刷新视图时比对 */
  get currentPath(): string | null {
    return this.currentFile ? this.currentFile.path : null;
  }

  getIcon(): string {
    return "apple";
  }

  async onOpen(): Promise<void> {
    this.buildUi();
    this.bindInteractions();
  }

  async onLoadFile(file: TFile): Promise<void> {
    this.currentFile = file;
    this.overridePreview = null;
    this.analysis = null;
    this.sidecarPdfPath = null;
    if (!this.stageEl) this.buildUi();

    this.setLoading(file);
    try {
      const buffer = await this.app.vault.readBinary(file);
      const bytes = new Uint8Array(buffer);
      const limitMB = this.plugin.settings.maxFileSizeMB;
      const result = analyzeIwork(bytes, {
        maxFileBytes: limitMB * 1024 * 1024,
        maxTotalBytes: Math.max(limitMB, 96) * 1024 * 1024,
        loadMedia: this.plugin.settings.loadEmbeddedMedia,
        maxMediaCount: this.plugin.settings.maxMediaCount,
      });
      result.kind = kindFromPath(file.path);
      this.analysis = result;

      // 同目录同名 PDF 优先：它是矢量渲染，清晰度远高于容器内的位图封面
      if (result.ok && this.plugin.settings.preferSidecarPdf) {
        const sidecar = this.findSidecarPdf(file);
        if (sidecar) {
          try {
            const pdfBuffer = await this.app.vault.readBinary(sidecar);
            this.sidecarPdfPath = sidecar.path;
            this.renderPdf(new Uint8Array(pdfBuffer), sidecar.path);
            this.renderStatus(result);
            return;
          } catch {
            this.sidecarPdfPath = null;
          }
        }
      }

      this.render();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.renderFatal(`读取文件失败：${message}`);
    }
  }

  /** 查找与文档同目录、同名（仅扩展名不同）的 PDF */
  private findSidecarPdf(file: TFile): TFile | null {
    const slash = file.path.lastIndexOf("/");
    const dir = slash === -1 ? "" : file.path.slice(0, slash);
    const rel = dir ? `${dir}/${file.basename}.pdf` : `${file.basename}.pdf`;
    const found = this.app.vault.getAbstractFileByPath(rel);
    return found instanceof TFile ? found : null;
  }

  async onUnloadFile(_file: TFile): Promise<void> {
    this.clearUrls();
    this.layerEl = null;
    this.pdfMode = false;
    this.lastPdf = null;
  }

  async onClose(): Promise<void> {
    this.clearUrls();
  }

  /* ---------------------------- UI 构建 ---------------------------- */

  private buildUi(): void {
    this.contentEl.empty();
    this.contentEl.addClass("iwork-view");

    const root = this.contentEl.createDiv({ cls: "iwork-root" });
    root.tabIndex = 0;
    this.rootEl = root;

    const toolbar = root.createDiv({ cls: "iwork-toolbar" });
    const title = toolbar.createDiv({ cls: "iwork-title" });
    this.badgeEl = title.createSpan({ cls: "iwork-badge", text: "IWORK" });
    this.nameEl = title.createSpan({ cls: "iwork-name", text: "" });

    const actions = toolbar.createDiv({ cls: "iwork-actions" });
    const zoomOut = this.makeButton(actions, "minus", "缩小");
    zoomOut.addEventListener("click", () => this.setZoom(this.zoom / 1.2));
    this.zoomLabelEl = actions.createSpan({ cls: "iwork-zoom-label", text: "100%" });
    const zoomIn = this.makeButton(actions, "plus", "放大");
    zoomIn.addEventListener("click", () => this.setZoom(this.zoom * 1.2));
    const fitBtn = this.makeButton(actions, "maximize", "适应窗口（快捷键 0）");
    fitBtn.addEventListener("click", () => this.fitToStage());
    const actualBtn = this.makeButton(actions, "scan-line", "原始尺寸（快捷键 1）");
    actualBtn.addEventListener("click", () => this.actualSize());
    const divider = actions.createDiv({ cls: "iwork-divider" });
    divider.setAttr("aria-hidden", "true");

    this.exportBtn = this.makeButton(actions, "download", "导出封面图");
    this.exportBtn.addEventListener("click", () => void this.exportPreview());
    this.pdfBtn = this.makeButton(actions, "file-text", "以 PDF 全文视图查看");
    this.pdfBtn.hidden = true;
    this.pdfBtn.addEventListener("click", () => void this.togglePdfView());
    this.mediaBtn = this.makeButton(actions, "images", "显示 / 隐藏内嵌媒体面板");
    this.mediaBtn.addEventListener("click", () => this.toggleDrawer());
    const reloadBtn = this.makeButton(actions, "refresh-cw", "重新解析");
    reloadBtn.addEventListener("click", () => {
      if (this.currentFile) void this.onLoadFile(this.currentFile);
    });

    const main = root.createDiv({ cls: "iwork-main" });
    this.stageEl = main.createDiv({ cls: "iwork-stage" });
    this.stageEl.tabIndex = 0;
    this.drawerEl = main.createDiv({ cls: "iwork-drawer is-hidden" });
    this.drawerEl.setAttr("aria-label", "内嵌媒体");
    this.statusEl = root.createDiv({ cls: "iwork-status" });
  }

  private makeButton(parent: HTMLElement, icon: string, label: string): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: "clickable-icon iwork-btn",
      attr: { type: "button", "aria-label": label, title: label },
    });
    setIcon(btn, icon);
    return btn;
  }

  private bindInteractions(): void {
    const stage = this.stageEl;
    if (!stage) return;

    this.registerDomEvent(
      stage,
      "wheel",
      (ev: WheelEvent) => {
        if (!this.layerEl) return;
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        this.setZoom(this.zoom * factor);
      },
      { passive: false }
    );

    this.registerDomEvent(stage, "pointerdown", (ev: PointerEvent) => {
      if (!this.layerEl || ev.button !== 0) return;
      this.dragging = true;
      this.dragStartX = ev.clientX;
      this.dragStartY = ev.clientY;
      this.dragOriginX = this.tx;
      this.dragOriginY = this.ty;
      stage.setPointerCapture(ev.pointerId);
      stage.addClass("is-dragging");
      this.rootEl?.focus();
    });

    this.registerDomEvent(stage, "pointermove", (ev: PointerEvent) => {
      if (!this.dragging) return;
      this.tx = this.dragOriginX + (ev.clientX - this.dragStartX);
      this.ty = this.dragOriginY + (ev.clientY - this.dragStartY);
      this.applyTransform();
    });

    const endDrag = (ev: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      stage.removeClass("is-dragging");
      if (stage.hasPointerCapture(ev.pointerId)) stage.releasePointerCapture(ev.pointerId);
    };
    this.registerDomEvent(stage, "pointerup", endDrag);
    this.registerDomEvent(stage, "pointercancel", endDrag);

    this.registerDomEvent(stage, "dblclick", () => {
      if (!this.layerEl) return;
      if (this.zoom > 1.02) this.fitToStage();
      else this.setZoom(2);
    });

    this.registerDomEvent(this.rootEl as HTMLElement, "keydown", (ev: KeyboardEvent) => {
      if (!this.layerEl) return;
      const key = ev.key;
      if (key === "0" || key === "f" || key === "F") {
        ev.preventDefault();
        this.fitToStage();
      } else if (key === "1") {
        ev.preventDefault();
        this.actualSize();
      } else if (key === "+" || key === "=") {
        ev.preventDefault();
        this.setZoom(this.zoom * 1.2);
      } else if (key === "-") {
        ev.preventDefault();
        this.setZoom(this.zoom / 1.2);
      }
    });

    const observer = new ResizeObserver(() => {
      if (this.fitMode) this.fitToStage();
    });
    observer.observe(stage);
    this.register(() => observer.disconnect());
  }

  /* ---------------------------- 渲染 ---------------------------- */

  private setLoading(file: TFile): void {
    if (!this.nameEl || !this.badgeEl) return;
    this.nameEl.setText(file.name);
    const kind = kindFromPath(file.path);
    this.badgeEl.setText(KIND_LABEL[kind]);
    this.badgeEl.className = `iwork-badge iwork-badge-${kind}`;
    if (this.exportBtn) this.exportBtn.disabled = true;
    if (this.mediaBtn) this.mediaBtn.disabled = true;
    if (this.pdfBtn) this.pdfBtn.hidden = true;
    this.pdfMode = false;
    this.lastPdf = null;
    if (this.statusEl) this.statusEl.setText(`读取中… ${formatBytes(file.stat.size)}`);

    if (this.stageEl) {
      this.clearUrls();
      this.layerEl = null;
      this.stageEl.empty();
      this.stageEl.addClass("is-empty");
      this.stageEl.createDiv({ cls: "iwork-loading", text: "正在解析 iWork 容器…" });
    }
  }

  private render(): void {
    const file = this.currentFile;
    const analysis = this.analysis;
    if (!file || !analysis) return;

    if (!analysis.ok) {
      this.renderFatal(analysis.error ?? "无法解析该 iWork 文件");
      return;
    }

    this.pdfMode = false;
    const asset = this.overridePreview ?? analysis.preview;
    if (asset) {
      this.renderImage(asset, this.overridePreview ? "内嵌媒体" : asset.path);
    } else if (analysis.previewPdf) {
      this.renderPdf(analysis.previewPdf);
    } else {
      this.renderEmpty(analysis);
    }

    this.renderMedia(analysis);
    this.renderStatus(analysis);

    if (this.exportBtn) this.exportBtn.disabled = !asset;
    if (this.mediaBtn) {
      this.mediaBtn.disabled = analysis.mediaCount === 0;
    }
    if (this.pdfBtn) {
      // 只有"已经看到位图封面"时，切换全文 PDF 才有意义
      this.pdfBtn.hidden = !(analysis.pdfPath && asset);
      this.updatePdfButton();
    }
  }

  private renderImage(asset: IworkAsset, label: string): void {
    const stage = this.stageEl;
    if (!stage) return;

    stage.empty();
    stage.removeClass("is-empty");
    stage.removeClass("is-pdf");
    this.releasePreviewUrl();
    this.layerEl = null;

    const layer = stage.createDiv({ cls: "iwork-canvas" });
    layer.setAttr("role", "img");
    layer.setAttr("aria-label", `${this.currentFile?.basename ?? "iWork"} — ${label}`);
    this.layerEl = layer;

    const url = URL.createObjectURL(new Blob([toArrayBuffer(asset.bytes)], { type: asset.mime }));
    this.previewUrl = url;

    // 先用游离的 Image 解码，拿到真实尺寸后再决定是否走 canvas 增强
    const img = new Image();
    img.decoding = "async";
    img.addEventListener("error", () => {
      stage.empty();
      stage.addClass("is-empty");
      this.layerEl = null;
      const box = stage.createDiv({ cls: "iwork-empty" });
      box.createEl("h3", { text: "预览图无法解码" });
      box.createEl("p", {
        text: `封面格式为 ${asset.mime}，当前 Chromium 内核可能不支持。可点击右上角导出按钮后用系统工具打开。`,
      });
    });

    img.addEventListener("load", () => {
      if (!this.layerEl) return;
      this.natW = img.naturalWidth || 1;
      this.natH = img.naturalHeight || 1;
      this.layerEl.style.width = `${this.natW}px`;
      this.layerEl.style.height = `${this.natH}px`;

      const enhanced = this.plugin.settings.enhancePreview
        ? renderEnhanced(img, SHARPEN_AMOUNT[this.plugin.settings.sharpenStrength] ?? 0.35, this.layerEl)
        : null;
      if (enhanced) {
        this.layerEl.appendChild(enhanced);
      } else {
        img.className = "iwork-img";
        img.style.width = `${this.natW}px`;
        img.style.height = `${this.natH}px`;
        this.layerEl.appendChild(img);
      }

      if (this.plugin.settings.defaultFit === "fit") this.fitToStage();
      else this.actualSize();
    });

    img.src = url;
  }

  private renderPdf(pdf: Uint8Array, sourcePath?: string): void {
    const stage = this.stageEl;
    if (!stage) return;
    stage.empty();
    stage.removeClass("is-empty");
    stage.addClass("is-pdf");
    this.releasePreviewUrl();
    this.layerEl = null;

    const url = URL.createObjectURL(new Blob([toArrayBuffer(pdf)], { type: "application/pdf" }));
    this.previewUrl = url;
    const frame = stage.createEl("iframe", { cls: "iwork-pdf" });
    frame.src = url;
    frame.title = "iWork PDF 预览";

    const hint = stage.createDiv({ cls: "iwork-pdf-hint" });
    hint.createSpan({
      cls: "iwork-pdf-label",
      text: sourcePath ? `PDF 预览 · ${sourcePath}` : "PDF 预览",
    });
    hint.createSpan({
      cls: "iwork-pdf-tip",
      text: "若上方为空白，说明当前环境未启用内置 PDF 渲染，可导出后用系统预览打开。",
    });
    const exportBtn = hint.createEl("button", { cls: "iwork-drawer-action", text: "导出 PDF" });
    exportBtn.addEventListener("click", () => void this.exportPdf());
  }

  private renderEmpty(analysis: IworkAnalysis): void {
    const stage = this.stageEl;
    if (!stage) return;
    stage.empty();
    stage.removeClass("is-pdf");
    stage.addClass("is-empty");
    this.releasePreviewUrl();
    this.layerEl = null;

    const box = stage.createDiv({ cls: "iwork-empty" });
    box.createEl("h3", { text: "这个 iWork 文件没有可用的封面预览" });
    box.createEl("p", {
      text:
        "容器内既没有 preview.jpg，也没有 QuickLook 缩略图。旧版模板或精简过的文档会出现这种情况，以下是容器内的文件结构（前 30 项）：",
    });

    const list = box.createEl("ul", { cls: "iwork-structure" });
    for (const item of analysis.structure.slice(0, 30)) {
      const li = list.createEl("li");
      li.createEl("code", { text: item.path });
      li.createSpan({ cls: "iwork-structure-size", text: formatBytes(item.size) });
    }

    if (analysis.media.length > 0) {
      box.createEl("p", {
        text: `容器内还有 ${analysis.media.length} 张内嵌图片，可以点击右上角的图片按钮打开媒体面板，挑一张作为封面。`,
      });
    }
  }

  private renderFatal(message: string): void {
    if (this.nameEl && this.currentFile) this.nameEl.setText(this.currentFile.name);
    if (this.exportBtn) this.exportBtn.disabled = true;
    if (this.mediaBtn) this.mediaBtn.disabled = true;
    if (this.statusEl) this.statusEl.setText("解析失败");
    const stage = this.stageEl;
    if (!stage) return;
    stage.empty();
    stage.addClass("is-empty");
    this.releasePreviewUrl();
    this.layerEl = null;
    const box = stage.createDiv({ cls: "iwork-empty" });
    box.createEl("h3", { text: "解析失败" });
    box.createEl("p", { text: message });
    box.createEl("p", {
      cls: "iwork-empty-hint",
      text: "请确认文件扩展名为 .pages / .numbers / .key，且文件由 Apple iWork 生成且未损坏。",
    });
  }

  private renderMedia(analysis: IworkAnalysis): void {
    const drawer = this.drawerEl;
    if (!drawer) return;

    drawer.empty();
    this.releaseMediaUrls();

    const head = drawer.createDiv({ cls: "iwork-drawer-head" });
    head.createSpan({ cls: "iwork-drawer-title", text: `内嵌媒体 ${analysis.media.length}` });
    if (analysis.media.length > 0) {
      const all = head.createEl("button", { cls: "iwork-drawer-action", text: "全部导出" });
      all.addEventListener("click", () => void this.exportAllMedia());
    }
    if (this.overridePreview) {
      const reset = head.createEl("button", { cls: "iwork-drawer-action", text: "还原封面" });
      reset.addEventListener("click", () => {
        this.overridePreview = null;
        this.render();
      });
    }

    const grid = drawer.createDiv({ cls: "iwork-media-grid" });
    if (analysis.media.length === 0) {
      grid.createDiv({
        cls: "iwork-media-hint",
        text: analysis.mediaCount > 0 ? "已按设置跳过加载，可在插件设置中调整上限。" : "该容器没有内嵌图片。",
      });
      return;
    }

    for (const asset of analysis.media) {
      const item = grid.createDiv({ cls: "iwork-media-item" });
      item.setAttr("title", `${asset.path} · ${formatBytes(asset.size)}`);
      item.setAttr("role", "button");
      item.tabIndex = 0;

      if (asset.decodable) {
        const url = URL.createObjectURL(new Blob([toArrayBuffer(asset.bytes)], { type: asset.mime }));
        this.mediaUrls.push(url);
        const thumb = item.createEl("img", { cls: "iwork-media-thumb" });
        thumb.src = url;
        thumb.alt = asset.path;
        thumb.draggable = false;
      } else {
        item.createSpan({ cls: "iwork-media-unsupported", text: extOfPath(asset.path).toUpperCase() });
      }

      const open = () => this.openMediaModal(asset);
      item.addEventListener("click", open);
      item.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          open();
        }
      });
    }
  }

  private renderStatus(analysis: IworkAnalysis): void {
    if (!this.statusEl) return;
    const parts: string[] = [];
    parts.push(analysis.container === "iwork-2013" ? "iWork 2013+ 容器" : analysis.container === "iwork-09" ? "iWork '09 容器" : "未知容器");
    parts.push(`${analysis.entryCount} 个条目`);
    parts.push(`未压缩 ${formatBytes(analysis.uncompressedTotal)}`);
    if (analysis.preview) {
      const p = analysis.preview;
      const dims = p.width && p.height ? ` · ${p.width}×${p.height}` : "";
      parts.push(`封面 ${p.path}（${formatBytes(p.size)}${dims}）`);
      const longSide = Math.max(p.width ?? 0, p.height ?? 0);
      if (longSide > 0 && longSide < 1280) {
        parts.push(`源图仅 ${longSide}px，已重采样增强`);
      }
    }
    if (this.sidecarPdfPath) {
      parts.push(`同名 PDF 矢量预览：${this.sidecarPdfPath}`);
    } else if (analysis.previewPdf) {
      parts.push("封面 preview.pdf");
    } else {
      parts.push("无封面");
    }
    if (analysis.mediaCount > 0) {
      parts.push(`内嵌媒体 ${analysis.media.length}/${analysis.mediaCount} 张`);
    }
    if (this.overridePreview) parts.push("当前显示：内嵌媒体");
    this.statusEl.setText(parts.join(" · "));
  }

  /* ---------------------------- 缩放与交互 ---------------------------- */

  private applyTransform(): void {
    if (!this.layerEl) return;
    this.layerEl.style.transform = `translate(calc(-50% + ${this.tx}px), calc(-50% + ${this.ty}px)) scale(${this.zoom})`;
    this.zoomLabelEl?.setText(`${Math.round(this.zoom * 100)}%`);
  }

  private setZoom(next: number): void {
    if (!this.layerEl) return;
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    this.zoom = clamped;
    this.fitMode = false;
    this.applyTransform();
  }

  private actualSize(): void {
    if (!this.layerEl) return;
    this.zoom = 1;
    this.tx = 0;
    this.ty = 0;
    this.fitMode = false;
    this.applyTransform();
  }

  private fitToStage(): void {
    const stage = this.stageEl;
    if (!stage || !this.layerEl) return;
    const pad = 40;
    const availW = Math.max(80, stage.clientWidth - pad);
    const availH = Math.max(80, stage.clientHeight - pad);
    // 放大上限 MAX_FIT_SCALE：源图分辨率有限时，宁可留白也不要拉成一片糊
    const scale = Math.min(availW / this.natW, availH / this.natH, MAX_FIT_SCALE);
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    this.tx = 0;
    this.ty = 0;
    this.fitMode = true;
    this.applyTransform();
  }

  private toggleDrawer(): void {
    if (!this.drawerEl) return;
    this.drawerEl.toggleClass("is-hidden", !this.drawerEl.hasClass("is-hidden"));
  }

  /* ---------------------------- 媒体 / 导出 ---------------------------- */

  private openMediaModal(asset: IworkAsset): void {
    new IworkMediaModal(this.app, asset, {
      useAsPreview: () => {
        this.overridePreview = asset;
        this.render();
      },
      exportOne: () => void this.exportAsset(asset),
    }).open();
  }

  private exportsDir(): string {
    const folder = this.currentFile?.parent;
    const base = folder && folder.path !== "/" ? folder.path : "";
    return base ? `${base}/_iWork-Exports` : "_iWork-Exports";
  }

  async exportPreview(): Promise<void> {
    const asset = this.overridePreview ?? this.analysis?.preview ?? null;
    if (!asset || !this.currentFile) {
      new Notice("当前文件没有可导出的封面图");
      return;
    }
    const name = `${sanitize(this.currentFile.basename)}-cover.${extOfPath(asset.path)}`;
    await this.writeAsset(this.exportsDir(), name, asset);
  }

  private async exportAsset(asset: IworkAsset): Promise<void> {
    if (!this.currentFile) return;
    const base = asset.path.split("/").pop() ?? "media";
    const stem = base.replace(/\.[^.]+$/, "");
    const name = `${sanitize(this.currentFile.basename)}-${sanitize(stem)}.${extOfPath(asset.path)}`;
    await this.writeAsset(this.exportsDir(), name, asset);
  }

  async exportAllMedia(): Promise<void> {
    const analysis = this.analysis;
    const file = this.currentFile;
    if (!analysis || !file || analysis.media.length === 0) {
      new Notice("没有可导出的内嵌媒体");
      return;
    }
    const dir = `${this.exportsDir()}/${sanitize(file.basename)}`;
    let ok = 0;
    for (const asset of analysis.media) {
      const base = asset.path.split("/").pop() ?? "media";
      const stem = base.replace(/\.[^.]+$/, "");
      const name = `${sanitize(stem)}.${extOfPath(asset.path)}`;
      const written = await this.writeAsset(dir, name, asset, true);
      if (written) ok++;
    }
    new Notice(ok > 0 ? `已导出 ${ok} 张图片到 ${dir}` : "导出失败，请检查控制台");
  }

  private async writeAsset(dir: string, name: string, asset: IworkAsset, silent = false): Promise<string | null> {
    return this.writeBytes(dir, name, asset.bytes, silent);
  }

  private async writeBytes(dir: string, name: string, bytes: Uint8Array, silent = false): Promise<string | null> {
    try {
      await ensureFolder(this.app.vault, dir);
      const path = await uniquePath(this.app.vault, dir, name);
      await this.app.vault.createBinary(path, toArrayBuffer(bytes));
      if (!silent) new Notice(`已导出到 ${path}`);
      return path;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!silent) new Notice(`导出失败：${message}`);
      return null;
    }
  }

  /* ---------------------------- PDF 全文视图 ---------------------------- */

  private updatePdfButton(): void {
    if (!this.pdfBtn) return;
    const label = this.pdfMode ? "返回封面视图" : "以 PDF 全文视图查看";
    this.pdfBtn.setAttribute("aria-label", label);
    this.pdfBtn.setAttribute("title", label);
  }

  private async togglePdfView(): Promise<void> {
    if (this.pdfMode) {
      this.render();
      return;
    }
    await this.showPdf();
  }

  private async showPdf(): Promise<void> {
    const file = this.currentFile;
    if (!file || !this.analysis?.pdfPath) return;
    try {
      const buffer = await this.app.vault.readBinary(file);
      const limit = this.plugin.settings.maxFileSizeMB * 1024 * 1024 * 2;
      const pdf = extractPreviewPdf(new Uint8Array(buffer), limit);
      if (!pdf) {
        new Notice("预览 PDF 无法读取，可能体积过大或已损坏");
        return;
      }
      this.lastPdf = pdf;
      this.pdfMode = true;
      this.renderPdf(pdf.bytes, pdf.path);
      this.updatePdfButton();
      if (this.statusEl) {
        this.statusEl.setText(`PDF 全文预览 · ${pdf.path} · ${formatBytes(pdf.bytes.length)}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`读取 PDF 预览失败：${message}`);
    }
  }

  private async exportPdf(): Promise<void> {
    const file = this.currentFile;
    const pdf =
      this.lastPdf ??
      (this.analysis?.previewPdf ? { path: "preview.pdf", bytes: this.analysis.previewPdf } : null);
    if (!file || !pdf) {
      new Notice("当前文件没有可导出的 PDF 预览");
      return;
    }
    const name = `${sanitize(file.basename)}-preview.pdf`;
    await this.writeBytes(this.exportsDir(), name, pdf.bytes);
  }

  /* ---------------------------- 清理 ---------------------------- */

  private releasePreviewUrl(): void {
    if (this.previewUrl) {
      URL.revokeObjectURL(this.previewUrl);
      this.previewUrl = null;
    }
  }

  private releaseMediaUrls(): void {
    for (const url of this.mediaUrls) URL.revokeObjectURL(url);
    this.mediaUrls = [];
  }

  private clearUrls(): void {
    this.releasePreviewUrl();
    this.releaseMediaUrls();
  }
}

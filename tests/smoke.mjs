/**
 * 装载与渲染冒烟测试。
 *
 * 目标：在没有真实 Obsidian 的环境里，把构建产物 main.js 装进一个
 * 模拟的 Obsidian 运行时（jsdom + obsidian API stub），跑通
 *   plugin.onload() → 注册视图 / 扩展名 / 命令
 *   view.onOpen()  → 构建 DOM
 *   view.onLoadFile() → 解析真实 iWork 容器并把封面、媒体渲染出来
 *   wheel 缩放、媒体弹窗、导出封面
 *
 * 它覆盖的是"代码在运行时会不会炸"这一层，而不是 Obsidian 的真实外观。
 *
 * 运行：node tests/smoke.mjs
 */

import assert from "node:assert/strict";
import path from "node:path";
import Module from "node:module";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

/* -------------------------- 1. jsdom 环境 -------------------------- */

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://localhost/",
  pretendToBeVisual: true,
});

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.Node = dom.window.Node;
globalThis.Blob = dom.window.Blob;
globalThis.URL = dom.window.URL;
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
globalThis.Image = dom.window.Image;

let urlCounter = 0;
const revokedUrls = [];
globalThis.URL.createObjectURL = () => `blob:mock/${++urlCounter}`;
globalThis.URL.revokeObjectURL = (url) => revokedUrls.push(url);

/* jsdom 不会真正解码图片：手动触发 load，并给出固定的像素尺寸 */
const IMAGE_W = 1600;
const IMAGE_H = 1131;
const imgProto = dom.window.HTMLImageElement.prototype;
Object.defineProperty(imgProto, "naturalWidth", { configurable: true, get: () => IMAGE_W });
Object.defineProperty(imgProto, "naturalHeight", { configurable: true, get: () => IMAGE_H });
const srcDesc = Object.getOwnPropertyDescriptor(imgProto, "src");
Object.defineProperty(imgProto, "src", {
  configurable: true,
  get() {
    return srcDesc ? srcDesc.get.call(this) : this.getAttribute("src");
  },
  set(value) {
    if (srcDesc) srcDesc.set.call(this, value);
    else this.setAttribute("src", value);
    setTimeout(() => this.dispatchEvent(new dom.window.Event("load")), 0);
  },
});

/* canvas 2D 上下文桩：记录 drawImage，用来断言增强路径真的执行了 */
let canvasDrawCount = 0;
dom.window.HTMLCanvasElement.prototype.getContext = function () {
  return {
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "low",
    filter: "",
    drawImage() {
      canvasDrawCount += 1;
    },
  };
};

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/* ------------- 2. 补齐 Obsidian 注入到 HTMLElement 的 DOM 扩展 ------------- */

function applyCls(el, cls) {
  if (typeof cls === "string") {
    el.className = cls;
  } else if (Array.isArray(cls)) {
    el.className = cls.join(" ");
  }
}

dom.window.HTMLElement.prototype.createEl = function (tag, opts, callback) {
  const el = this.ownerDocument.createElement(tag);
  if (typeof opts === "string") {
    el.className = opts;
  } else if (opts) {
    if (opts.cls) applyCls(el, opts.cls);
    if (opts.text !== undefined) el.textContent = String(opts.text);
    if (opts.attr) {
      for (const [key, value] of Object.entries(opts.attr)) {
        el.setAttribute(key, String(value));
      }
    }
  }
  this.appendChild(el);
  if (typeof callback === "function") callback(el);
  return el;
};

dom.window.HTMLElement.prototype.createDiv = function (opts, callback) {
  return this.createEl("div", opts, callback);
};

dom.window.HTMLElement.prototype.createSpan = function (opts, callback) {
  return this.createEl("span", opts, callback);
};

dom.window.HTMLElement.prototype.empty = function () {
  while (this.firstChild) this.removeChild(this.firstChild);
  return this;
};

dom.window.HTMLElement.prototype.setText = function (text) {
  this.textContent = text === null || text === undefined ? "" : String(text);
  return this;
};

dom.window.HTMLElement.prototype.addClass = function (...classes) {
  const list = classes.flatMap((c) => String(c).split(/\s+/)).filter(Boolean);
  this.classList.add(...list);
  return this;
};

dom.window.HTMLElement.prototype.removeClass = function (...classes) {
  const list = classes.flatMap((c) => String(c).split(/\s+/)).filter(Boolean);
  this.classList.remove(...list);
  return this;
};

dom.window.HTMLElement.prototype.toggleClass = function (cls, value) {
  if (value === undefined) this.classList.toggle(cls);
  else this.classList.toggle(cls, Boolean(value));
  return this;
};

dom.window.HTMLElement.prototype.hasClass = function (cls) {
  return this.classList.contains(cls);
};

dom.window.HTMLElement.prototype.setAttr = function (key, value) {
  if (value === null || value === false) this.removeAttribute(key);
  else this.setAttribute(key, String(value));
  return this;
};

dom.window.HTMLElement.prototype.setPointerCapture = function () {};
dom.window.HTMLElement.prototype.releasePointerCapture = function () {};
dom.window.HTMLElement.prototype.hasPointerCapture = function () {
  return false;
};

/* -------------------------- 3. obsidian API stub -------------------------- */

const notices = [];
const writtenFiles = [];
const createdFolders = [];

class TFile {
  constructor(filePath, size = 1024) {
    this.path = filePath;
    this.name = filePath.split("/").pop();
    const dot = this.name.lastIndexOf(".");
    this.basename = dot > 0 ? this.name.slice(0, dot) : this.name;
    this.extension = dot > 0 ? this.name.slice(dot + 1) : "";
    this.stat = { size };
    const dir = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
    this.parent = dir ? { path: dir } : null;
  }
}

class Notice {
  constructor(message) {
    notices.push(message);
  }
}

class Component {
  constructor() {
    this._cleanups = [];
    this._domEvents = [];
  }
  register(cb) {
    this._cleanups.push(cb);
  }
  registerDomEvent(el, type, cb, opts) {
    el.addEventListener(type, cb, opts);
    this._domEvents.push({ el, type, cb });
  }
  registerEvent() {}
  registerInterval() {}
}

class ItemView extends Component {
  constructor(leaf) {
    super();
    this.leaf = leaf;
    this.app = leaf.app;
    this.containerEl = document.createElement("div");
    this.containerEl.className = "workspace-leaf-content";
    this._contentEl = document.createElement("div");
    this._contentEl.className = "view-content";
    this.containerEl.appendChild(this._contentEl);
    this.file = null;
  }
  get contentEl() {
    return this._contentEl;
  }
  async onOpen() {}
  async onClose() {}
  getViewType() {
    return "item-view";
  }
  getDisplayText() {
    return "";
  }
  getIcon() {
    return "";
  }
}

class FileView extends ItemView {
  constructor(leaf) {
    super(leaf);
    this.allowNoFile = false;
  }
  async onLoadFile(file) {
    this.file = file;
  }
  async onUnloadFile() {}
  getState() {
    return { file: this.file ? this.file.path : null };
  }
}

class Modal {
  static instances = [];
  constructor(app) {
    this.app = app;
    this.titleEl = document.createElement("div");
    this.contentEl = document.createElement("div");
    this.containerEl = document.createElement("div");
    Modal.instances.push(this);
  }
  open() {
    if (this.onOpen) this.onOpen();
  }
  close() {
    if (this.onClose) this.onClose();
  }
}

class FuzzySuggestModal extends Modal {
  constructor(app) {
    super(app);
    this.placeholder = "";
  }
  setPlaceholder(text) {
    this.placeholder = text;
  }
}

class Plugin {
  static failExtensions = [];

  constructor(app, manifest) {
    this.app = app;
    this.manifest = manifest;
    this.commands = [];
    this.registeredViews = [];
    this.registeredExtensions = [];
    this.settingTabs = [];
  }
  addCommand(command) {
    this.commands.push(command);
    return command;
  }
  registerView(type, creator) {
    this.registeredViews.push({ type, creator });
  }
  registerExtensions(extensions, viewType) {
    if (Plugin.failExtensions.some((ext) => extensions.includes(ext))) {
      throw new Error(`Extension "${extensions.join(",")}" is already registered`);
    }
    this.registeredExtensions.push({ extensions, viewType });
  }
  addSettingTab(tab) {
    this.settingTabs.push(tab);
  }
  registerEvent() {}
  registerDomEvent() {}
  register() {}
  registerInterval() {}
  async loadData() {
    return null;
  }
  async saveData() {}
}

class PluginSettingTab {
  constructor(app, plugin) {
    this.app = app;
    this.plugin = plugin;
    this.containerEl = document.createElement("div");
  }
}

class Setting {
  constructor(containerEl) {
    this.containerEl = containerEl;
  }
  setName() {
    return this;
  }
  setHeading() {
    return this;
  }
  setDesc() {
    return this;
  }
  addDropdown() {
    return this;
  }
  addToggle() {
    return this;
  }
  addSlider() {
    return this;
  }
}

function setIcon(el, name) {
  el.setAttribute("data-icon", name);
}

const obsidianStub = {
  Plugin,
  ItemView,
  FileView,
  Modal,
  FuzzySuggestModal,
  Notice,
  PluginSettingTab,
  Setting,
  TFile,
  setIcon,
  MarkdownView: class {},
  Vault: class {},
  WorkspaceLeaf: class {},
  App: class {},
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "obsidian") return obsidianStub;
  return originalLoad.call(this, request, parent, isMain);
};

/* -------------------------- 4. mock app / vault -------------------------- */

let zipBytes = new Uint8Array();

const app = {
  vault: {
    adapter: {
      async exists() {
        return true;
      },
    },
    async readBinary(target) {
      if (target && sidecarPdf && target === sidecarPdf) return new Uint8Array(PDF_STUB).buffer;
      return zipBytes.slice().buffer;
    },
    getFiles() {
      return [];
    },
    getAbstractFileByPath(path) {
      if (sidecarPdf && path === sidecarPdf.path) return sidecarPdf;
      return null;
    },
    async createFolder(folderPath) {
      createdFolders.push(folderPath);
    },
    async createBinary(filePath, data) {
      writtenFiles.push({ path: filePath, bytes: data.byteLength });
      return new TFile(filePath);
    },
    on() {
      return {};
    },
  },
  workspace: {
    getActiveViewOfType() {
      return null;
    },
    getLeavesOfType() {
      return [];
    },
    getLeaf() {
      return { openFile: async () => {} };
    },
    onLayoutReady(cb) {
      cb();
    },
  },
};

const leaf = { app };

/* -------------------------- 5. 构造 iWork 样本 -------------------------- */

const { zipSync } = require("fflate");

const JPEG_1PX = new Uint8Array(
  Buffer.from(
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
    "base64"
  )
);

const PNG_1PX = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);

const PDF_STUB = new Uint8Array(Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"));

function buildPagesZip() {
  return zipSync({
    "preview.jpg": [JPEG_1PX, { level: 0 }],
    "QuickLook/Preview.pdf": [PDF_STUB, { level: 0 }],
    "Index.zip": zipSync({ "Index/Document.iwa": new Uint8Array([1, 2, 3]) }),
    "Data/photo-1.png": PNG_1PX,
    "Data/photo-2.jpg": JPEG_1PX,
  });
}

const tick = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

/* -------------------------- 6. 执行测试 -------------------------- */

const results = [];
function check(name, fn) {
  try {
    const out = fn();
    if (out && typeof out.then === "function") throw new Error("check 不应接收异步函数");
    results.push({ name, ok: true });
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`    ${error && error.message ? error.message : error}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`    ${error && error.message ? error.message : error}`);
  }
}

const PluginClass = require(path.join(root, "main.js")).default;

const plugin = new PluginClass(app, { id: "iwork-preview", name: "iWork Preview" });
await plugin.onload();

check("插件注册了 iwork-preview-view 视图", () => {
  const view = plugin.registeredViews.find((v) => v.type === "iwork-preview-view");
  assert.ok(view, "未注册视图");
  assert.equal(typeof view.creator, "function");
});

check("插件把 4 个扩展名绑定到该视图", () => {
  const entries = plugin.registeredExtensions.filter((e) => e.viewType === "iwork-preview-view");
  assert.ok(entries.length > 0, "未注册扩展名");
  const all = entries.flatMap((e) => e.extensions);
  for (const ext of ["pages", "numbers", "key", "keynote"]) {
    assert.ok(all.includes(ext), `缺少扩展名 ${ext}`);
  }
});

check("注册了 4 条命令（含诊断）", () => {
  const ids = plugin.commands.map((c) => c.id).sort();
  assert.deepEqual(ids, [
    "export-iwork-cover",
    "export-iwork-media",
    "iwork-diagnostics",
    "open-iwork-file",
  ]);
});

check("视图工厂能创建出可用的视图实例", () => {
  const factory = plugin.registeredViews[0].creator;
  const view = factory(leaf);
  assert.ok(view instanceof FileView);
  assert.equal(view.getViewType(), "iwork-preview-view");
  assert.equal(view.getIcon(), "apple");
  assert.equal(view.allowNoFile, true);
});

const view = plugin.registeredViews[0].creator(leaf);
await view.onOpen();

check("onOpen 后工具栏 / 舞台 / 状态栏齐备", () => {
  assert.ok(view.contentEl.querySelector(".iwork-root"));
  assert.ok(view.contentEl.querySelector(".iwork-toolbar"));
  assert.ok(view.contentEl.querySelector(".iwork-stage"));
  assert.ok(view.contentEl.querySelector(".iwork-status"));
});

let sidecarPdf = null;
zipBytes = buildPagesZip();
const file = new TFile("论文/年度报告.pages", zipBytes.byteLength);
await view.onLoadFile(file);
await tick();

check("解析后渲染出封面，默认走 canvas 高清重采样", () => {
  const layer = view.contentEl.querySelector(".iwork-canvas");
  assert.ok(layer, "未渲染封面图层");
  const node = layer.firstElementChild;
  assert.equal(node && node.tagName, "CANVAS", "默认应使用 canvas 重采样");
  assert.equal(node.width, Math.round(IMAGE_W * 1.875), "canvas 应放大到约 1.875 倍");
  assert.ok(canvasDrawCount > 0, "未执行 drawImage");
  assert.equal(layer.style.width, `${IMAGE_W}px`);
  assert.match(layer.getAttribute("aria-label"), /年度报告 — preview\.jpg/);
});

check("文档类型徽标与文件名正确", () => {
  assert.equal(view.contentEl.querySelector(".iwork-badge").textContent, "PAGES");
  assert.equal(view.contentEl.querySelector(".iwork-name").textContent, "年度报告.pages");
  assert.equal(view.getDisplayText(), "年度报告.pages");
});

check("状态栏包含容器信息与封面来源", () => {
  const text = view.contentEl.querySelector(".iwork-status").textContent;
  assert.match(text, /iWork 2013\+ 容器/);
  assert.match(text, /preview\.jpg/);
  assert.match(text, /1×1/, "状态栏应标注封面真实分辨率");
  assert.match(text, /内嵌媒体 2\/2 张/);
});

check("内嵌媒体面板渲染出 2 个缩略图", () => {
  const items = view.contentEl.querySelectorAll(".iwork-media-item");
  assert.equal(items.length, 2);
  assert.equal(view.contentEl.querySelectorAll(".iwork-media-thumb").length, 2);
});

check("滚轮缩放改变 transform 与百分比标签", () => {
  const stage = view.contentEl.querySelector(".iwork-stage");
  const label = view.contentEl.querySelector(".iwork-zoom-label");
  const before = label.textContent;
  const wheel = new dom.window.WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
  stage.dispatchEvent(wheel);
  const layer = view.contentEl.querySelector(".iwork-canvas");
  assert.ok(layer.style.transform.includes("scale("));
  assert.notEqual(label.textContent, before, "缩放百分比未更新");
});

check("点击媒体缩略图打开大图弹窗", () => {
  const item = view.contentEl.querySelectorAll(".iwork-media-item")[0];
  item.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  const modal = Modal.instances[Modal.instances.length - 1];
  assert.ok(modal.contentEl.querySelector(".iwork-modal-img"), "弹窗未渲染图片");
  assert.match(modal.titleEl.textContent, /Data\/photo-/);
});

check("弹窗内点“在主视图显示”会切换封面", () => {
  const modal = Modal.instances[Modal.instances.length - 1];
  const buttons = Array.from(modal.contentEl.querySelectorAll("button"));
  const useBtn = buttons.find((b) => b.textContent === "在主视图显示");
  assert.ok(useBtn, "未找到按钮");
  useBtn.click();
  assert.match(view.contentEl.querySelector(".iwork-status").textContent, /当前显示：内嵌媒体/);
});

await checkAsync("导出封面图写入 vault 且自动建目录", async () => {
  await view.exportPreview();
  assert.ok(createdFolders.includes("论文/_iWork-Exports"), "未创建导出目录");
  const record = writtenFiles[writtenFiles.length - 1];
  assert.equal(record.path, "论文/_iWork-Exports/年度报告-cover.jpg");
  assert.ok(record.bytes > 0);
});

await checkAsync("工具栏出现 PDF 按钮，可切换全文视图再返回封面", async () => {
  const pdfBtn = view.contentEl.querySelector('button[data-icon="file-text"]');
  assert.ok(pdfBtn, "缺少 PDF 按钮");
  assert.equal(pdfBtn.hidden, false, "存在 preview.pdf 时按钮应可见");

  pdfBtn.click();
  await tick();
  assert.ok(view.contentEl.querySelector(".iwork-pdf"), "未渲染 PDF iframe");
  assert.match(view.contentEl.querySelector(".iwork-status").textContent, /PDF 全文预览/);
  assert.match(view.contentEl.querySelector(".iwork-pdf-label").textContent, /QuickLook\/Preview\.pdf/);

  pdfBtn.click();
  await tick();
  assert.ok(view.contentEl.querySelector(".iwork-canvas"), "未回到封面视图");
  assert.equal(pdfBtn.hidden, false);
});

await checkAsync("PDF 视图内可导出全文 PDF", async () => {
  const pdfBtn = view.contentEl.querySelector('button[data-icon="file-text"]');
  pdfBtn.click();
  await tick();
  const hint = view.contentEl.querySelector(".iwork-pdf-hint");
  const exportBtn = Array.from(hint.querySelectorAll("button")).find((b) => b.textContent === "导出 PDF");
  assert.ok(exportBtn, "缺少导出 PDF 按钮");
  exportBtn.click();
  await tick();
  const record = writtenFiles[writtenFiles.length - 1];
  assert.equal(record.path, "论文/_iWork-Exports/年度报告-preview.pdf");
  assert.ok(record.bytes > 0);
});

await checkAsync("全部导出把两张媒体写入子目录", async () => {
  await view.exportAllMedia();
  const mediaWrites = writtenFiles.filter((w) => w.path.startsWith("论文/_iWork-Exports/年度报告/"));
  assert.equal(mediaWrites.length, 2, "媒体导出数量不符");
  assert.ok(notices.some((n) => n.includes("已导出 2 张图片")));
});

await checkAsync("关闭高清重采样后回退为原始位图", async () => {
  plugin.settings.enhancePreview = false;
  zipBytes = buildPagesZip();
  await view.onLoadFile(new TFile("年度报告.pages", zipBytes.byteLength));
  await tick();
  const layer = view.contentEl.querySelector(".iwork-canvas");
  assert.ok(layer, "未渲染封面图层");
  assert.equal(layer.firstElementChild.tagName, "IMG", "关闭后应直接使用原始位图");

  plugin.settings.enhancePreview = true;
  await view.onLoadFile(new TFile("年度报告.pages", zipBytes.byteLength));
  await tick();
});

await checkAsync("同目录同名 PDF 存在时自动改用矢量渲染", async () => {
  sidecarPdf = new TFile("论文/年度报告.pdf");
  zipBytes = buildPagesZip();
  await view.onLoadFile(new TFile("论文/年度报告.pages", zipBytes.byteLength));
  await tick();
  assert.ok(view.contentEl.querySelector(".iwork-pdf"), "应渲染 PDF iframe");
  assert.match(view.contentEl.querySelector(".iwork-status").textContent, /同名 PDF 矢量预览/);

  sidecarPdf = null;
  await view.onLoadFile(new TFile("论文/年度报告.pages", zipBytes.byteLength));
  await tick();
  assert.ok(view.contentEl.querySelector(".iwork-canvas"), "无同名 PDF 时应回到位图封面");
});

await checkAsync("切换到 Numbers 文件会重建视图", async () => {
  const numbers = zipSync({
    "preview.jpg": [JPEG_1PX, { level: 0 }],
    "Index.zip": zipSync({ "Index/Document.iwa": new Uint8Array([4, 5, 6]) }),
  });
  zipBytes = numbers;
  await view.onLoadFile(new TFile("预算.numbers", numbers.byteLength));
  assert.equal(view.contentEl.querySelector(".iwork-badge").textContent, "NUMBERS");
  assert.equal(view.contentEl.querySelectorAll(".iwork-media-item").length, 0);
  assert.equal(view.contentEl.querySelector('button[data-icon="file-text"]').hidden, true);
});

await checkAsync("损坏文件给出降级提示而不抛错", async () => {
  zipBytes = new Uint8Array(Buffer.from("definitely not a zip"));
  await view.onLoadFile(new TFile("坏文件.pages", 32));
  const empty = view.contentEl.querySelector(".iwork-empty");
  assert.ok(empty, "未显示错误状态");
  assert.match(empty.textContent, /解析失败/);
  assert.equal(view.contentEl.querySelector(".iwork-canvas"), null);
});

await checkAsync("onClose 释放所有 blob URL", async () => {
  zipBytes = buildPagesZip();
  await view.onLoadFile(new TFile("再打开.pages", zipBytes.byteLength));
  const created = urlCounter;
  await view.onClose();
  assert.equal(revokedUrls.length, created, "存在未释放的 blob URL");
});

await checkAsync("扩展名被别的插件占用时，插件依然能启用", async () => {
  Plugin.failExtensions = ["pages"];
  const second = new PluginClass(app, { id: "iwork-preview", version: "1.1.1" });
  await second.onload();
  const accepted = second.registeredExtensions.map((e) => e.extensions[0]).sort();
  assert.deepEqual(accepted, ["key", "keynote", "numbers"], "冲突扩展名应被跳过而非中断启用");
  assert.ok(notices.some((n) => n.includes("已被其他插件占用")), "未给出冲突提示");
  Plugin.failExtensions = [];
});

await checkAsync("诊断命令输出目录与扩展名归属", async () => {
  const cmd = plugin.commands.find((c) => c.id === "iwork-diagnostics");
  assert.ok(cmd, "缺少诊断命令");
  await cmd.callback();
  assert.ok(notices.some((n) => n.includes("诊断报告")), "诊断未给出提示");
});

/* -------------------------- 7. 汇总 -------------------------- */

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed, ${results.length} total`);
if (failed > 0) process.exit(1);

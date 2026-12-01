/**
 * 解析层单元测试。
 *
 * 这里直接构造与真实 iWork 容器结构一致的 ZIP（preview.jpg / QuickLook
 * 缩略图 / Index.zip / Data/*.png），验证：
 *   - stored(0) 与 deflate(8) 两种压缩方式都能正确读出原始字节
 *   - 封面优先级、降级链、体积上限与媒体数量限制
 *   - 非 ZIP 输入、损坏输入的错误分支
 *
 * 运行：npm test
 */

import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

await esbuild.build({
  entryPoints: [path.join(root, "src/iwork.ts")],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node18",
  outfile: path.join(__dirname, "dist/iwork.cjs"),
  logLevel: "silent",
});

const { analyzeIwork, extractPreviewPdf, kindFromPath, probeImageSize } = require("./dist/iwork.cjs");
const { zipSync } = require("fflate");

/* ----------------------------- 样本素材 ----------------------------- */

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

const IWA_STUB = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);

/** 用 fflate 生成 ZIP；level 为 0 时模拟 stored 条目，否则为 deflate */
function makeZip(files) {
  const payload = {};
  for (const [name, spec] of Object.entries(files)) {
    if (Array.isArray(spec)) payload[name] = spec;
    else payload[name] = [spec, {}];
  }
  return zipSync(payload);
}

function bytesEqual(a, b) {
  assert.equal(a.length, b.length, `字节长度不一致：${a.length} vs ${b.length}`);
  assert.deepEqual(Array.from(a), Array.from(b));
}

/* ------------------------------ 用例 ------------------------------ */

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

/** 只含 SOI + SOF0 + EOI 的头部，用于验证尺寸解析（不做真正解码） */
function fakeJpeg(width, height) {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9,
  ]);
}

test("从 JPEG 头部读出像素尺寸", () => {
  assert.deepEqual(probeImageSize(fakeJpeg(1600, 1200)), { width: 1600, height: 1200 });
  assert.deepEqual(probeImageSize(fakeJpeg(1024, 768)), { width: 1024, height: 768 });
});

test("从 PNG 头部读出像素尺寸", () => {
  assert.deepEqual(probeImageSize(PNG_1PX), { width: 1, height: 1 });
});

test("无法识别的字节不会误报尺寸", () => {
  assert.equal(probeImageSize(new Uint8Array([1, 2, 3])), null);
  assert.equal(probeImageSize(new Uint8Array(0)), null);
});

test("封面择优：QuickLook 缩略图更大时优先选它", () => {
  const zip = makeZip({
    "preview.jpg": [fakeJpeg(512, 384), { level: 0 }],
    "QuickLook/Thumbnail.jpg": [fakeJpeg(1600, 1200), { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
  });

  const r = analyzeIwork(zip);
  assert.ok(r.preview);
  assert.equal(r.preview.path, "QuickLook/Thumbnail.jpg", "应选像素面积更大的封面");
  assert.equal(r.preview.width, 1600);
  assert.equal(r.preview.height, 1200);
  assert.equal(r.previewCandidates.length, 2, "两个候选都应被量出尺寸");
  const chosen = r.previewCandidates.find((c) => c.chosen);
  assert.equal(chosen.path, "QuickLook/Thumbnail.jpg");
  assert.equal(r.previewCandidates.find((c) => c.path === "preview.jpg").width, 512);
});

test("封面择优：preview.jpg 更大时保持首选", () => {
  const zip = makeZip({
    "preview.jpg": [fakeJpeg(2048, 1536), { level: 0 }],
    "QuickLook/Thumbnail.jpg": [fakeJpeg(512, 384), { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
  });

  const r = analyzeIwork(zip);
  assert.equal(r.preview.path, "preview.jpg");
  assert.equal(r.preview.width, 2048);
});

test("新版 Pages 容器：stored 封面 + deflate 媒体", () => {
  const zip = makeZip({
    "preview.jpg": [JPEG_1PX, { level: 0 }], // stored
    "preview-micro.jpg": [JPEG_1PX, { level: 0 }],
    "QuickLook/Thumbnail.jpg": [JPEG_1PX, { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
    "Metadata/Document.iwa": IWA_STUB,
    "Data/a.png": PNG_1PX, // deflate
    "Data/b.jpg": JPEG_1PX,
  });

  const r = analyzeIwork(zip);
  assert.equal(r.ok, true);
  assert.equal(r.container, "iwork-2013");
  assert.equal(r.entryCount, 7);
  assert.ok(r.preview, "应命中 preview.jpg");
  assert.equal(r.preview.path, "preview.jpg");
  assert.equal(r.preview.mime, "image/jpeg");
  bytesEqual(r.preview.bytes, JPEG_1PX);
  assert.equal(r.mediaCount, 2, "内嵌媒体应为 Data 下的两张图");
  assert.equal(r.media.length, 2);
  assert.deepEqual(
    r.media.map((m) => m.path).sort(),
    ["Data/a.png", "Data/b.jpg"]
  );
  const png = r.media.find((m) => m.path === "Data/a.png");
  bytesEqual(png.bytes, PNG_1PX);
});

test("无 preview.jpg 时回退到 QuickLook 缩略图", () => {
  const zip = makeZip({
    "QuickLook/Thumbnail.jpg": [JPEG_1PX, { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
    "Data/media-1.png": PNG_1PX,
  });
  const r = analyzeIwork(zip);
  assert.equal(r.preview.path, "QuickLook/Thumbnail.jpg");
  assert.equal(r.mediaCount, 1);
});

test("只有预览 PDF 时保留矢量封面", () => {
  const pdf = new Uint8Array(Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"));
  const zip = makeZip({
    "preview.pdf": [pdf, { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
  });
  const r = analyzeIwork(zip);
  assert.equal(r.preview, null);
  assert.ok(r.previewPdf, "应保留 preview.pdf");
  bytesEqual(r.previewPdf, pdf);
});

test("封面体积超限时降级到次优先候选", () => {
  const bigJpeg = new Uint8Array(6000).fill(0x2a);
  const zip = makeZip({
    "preview.jpg": [bigJpeg, { level: 0 }],
    "QuickLook/Thumbnail.jpg": [JPEG_1PX, { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
  });
  const r = analyzeIwork(zip, { maxFileBytes: 2048 });
  assert.equal(r.preview.path, "QuickLook/Thumbnail.jpg", "大封面应被跳过");
});

test("媒体数量上限与体积上限生效", () => {
  const zip = makeZip({
    "preview.jpg": [JPEG_1PX, { level: 0 }],
    "Data/small.png": PNG_1PX,
    "Data/mid.jpg": new Uint8Array(1200).fill(0x30),
    "Data/big.jpg": new Uint8Array(4000).fill(0x31),
  });
  const limited = analyzeIwork(zip, { maxMediaCount: 2, maxFileBytes: 2048 });
  assert.equal(limited.mediaCount, 3, "统计数量不受加载上限影响");
  assert.equal(limited.media.length, 2, "最多加载 2 张");
  assert.deepEqual(
    limited.media.map((m) => m.path).sort(),
    ["Data/mid.jpg", "Data/small.png"],
    "超限的大图应被排除"
  );

  const noMedia = analyzeIwork(zip, { loadMedia: false });
  assert.equal(noMedia.media.length, 0);
  assert.equal(noMedia.mediaCount, 3);
});

test("文件名大小写不影响封面识别", () => {
  const zip = makeZip({
    "PREVIEW.JPG": [JPEG_1PX, { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
  });
  const r = analyzeIwork(zip);
  assert.equal(r.preview.path, "PREVIEW.JPG");
});

test("有位图封面时仍记录 PDF 路径，供按需加载全文视图", () => {
  const pdf = new Uint8Array(Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"));
  const zip = makeZip({
    "preview.jpg": [JPEG_1PX, { level: 0 }],
    "QuickLook/Preview.pdf": [pdf, { level: 0 }],
    "Index.zip": makeZip({ "Index/Document.iwa": IWA_STUB }),
  });
  const r = analyzeIwork(zip);
  assert.equal(r.preview.path, "preview.jpg");
  assert.equal(r.pdfPath, "QuickLook/Preview.pdf");
  assert.equal(r.previewPdf, null, "有位图封面时不应预先解压 PDF");

  const extracted = extractPreviewPdf(zip);
  assert.ok(extracted, "按需提取应成功");
  assert.equal(extracted.path, "QuickLook/Preview.pdf");
  bytesEqual(extracted.bytes, pdf);
});

test("iWork '09 容器识别", () => {
  const zip = makeZip({
    "index.xml.gz": new Uint8Array([0x1f, 0x8b, 0x08, 0x00]),
    "preview.jpg": [JPEG_1PX, { level: 0 }],
  });
  const r = analyzeIwork(zip);
  assert.equal(r.container, "iwork-09");
});

test("非 ZIP 输入返回可读错误", () => {
  const r = analyzeIwork(new Uint8Array(Buffer.from("not a zip at all, just text")));
  assert.equal(r.ok, false);
  assert.match(r.error, /ZIP/);
  assert.equal(r.preview, null);
});

test("截断的 ZIP 不会抛出异常", () => {
  const zip = makeZip({ "preview.jpg": [JPEG_1PX, { level: 0 }] });
  const broken = zip.slice(0, Math.max(10, zip.length - 20));
  const r = analyzeIwork(broken);
  assert.equal(typeof r.ok, "boolean");
});

test("examples/ 下的真实 ZIP 容器全部解析成功", () => {
  const cases = [
    ["examples/示例-Pages-研究报告.pages", "pages"],
    ["examples/示例-Numbers-预算表.numbers", "numbers"],
    ["examples/示例-Keynote-汇报.key", "keynote"],
  ];
  for (const [rel, kind] of cases) {
    const filePath = path.join(root, rel);
    assert.ok(fs.existsSync(filePath), `缺少示例文件 ${rel}`);
    const bytes = new Uint8Array(fs.readFileSync(filePath));
    const r = analyzeIwork(bytes);
    assert.equal(r.ok, true, rel);
    assert.equal(r.container, "iwork-2013", rel);
    assert.equal(r.preview.path, "preview.jpg", rel);
    assert.ok(r.preview.size > 100000, `${rel} 封面体积异常`);
    assert.ok(r.mediaCount >= 1, `${rel} 应包含内嵌媒体`);
    assert.equal(kindFromPath(rel), kind, rel);
  }
});

test("扩展名到文档类型的映射", () => {
  assert.equal(kindFromPath("a/b/报告.pages"), "pages");
  assert.equal(kindFromPath("预算.numbers"), "numbers");
  assert.equal(kindFromPath("演示.key"), "keynote");
  assert.equal(kindFromPath("演示.keynote"), "keynote");
  assert.equal(kindFromPath("a.md"), "unknown");
});

/* ------------------------------ 执行 ------------------------------ */

let passed = 0;
let failed = 0;

for (const item of tests) {
  try {
    await item.fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${item.name}`);
  } catch (error) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${item.name}`);
    console.log(`    ${error && error.message ? error.message : error}`);
  }
}

console.log(`\n${passed} passed, ${failed} failed, ${tests.length} total`);
if (failed > 0) process.exit(1);

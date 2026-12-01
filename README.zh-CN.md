# iWork Preview

![iwork-preview-cover](iwork-preview-cover.png)

**[English](./README.md) · 简体中文**

在 Obsidian 里直接预览 Apple 办公套件文件：`.pages`、`.numbers`、`.key`、`.keynote`。点开即见文档封面，支持缩放、平移、内嵌媒体浏览与一键导出；纯本地运行，不联网、不上传。

![渲染对比：左侧为浏览器直接拉伸，右侧为本插件 3× 重采样 + 亮度锐化](./screenshots/cover-compare.png)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/version-1.3.2-orange.svg)](./manifest.json)
[![Obsidian](https://img.shields.io/badge/Obsidian-%E2%89%A5%201.4.0-5c64cc.svg)](https://obsidian.md)

---

## 功能

| 能力 | 说明 |
| --- | --- |
| 四种扩展名 | `.pages`、`.numbers`、`.key`、`.keynote` |
| 封面预览 | 自动在容器内挑选像素最大的封面候选，适配明暗主题 |
| 高清渲染 | 最多 3× canvas 高质量重采样 + 亮度锐化，放大浏览更清晰 |
| 缩放与平移 | 滚轮缩放、拖拽平移、双击放大，状态栏显示真实分辨率与当前比例 |
| 矢量 PDF | 同目录存在同名 PDF（`报告.pages` ↔ `报告.pdf`）时优先走矢量渲染；旧版容器内嵌的 `Preview.pdf` 也可切换查看并导出 |
| 内嵌媒体 | 侧栏列出文档内插入的图片，点击看大图，可单张或批量导出 |
| 一键导出 | 封面、单张媒体、全部媒体，写入笔记同目录 `_iWork-Exports/`，重名自动加序号 |
| 容器结构降级 | 没有预览图时列出容器内的文件结构，便于判断文件是否损坏 |
| 诊断命令 | 一键打印插件目录、核心文件、扩展名归属与所有封面候选的分辨率 |
| 纯本地 | 不发起任何网络请求，解析全部在内存中完成 |

## 安装

### 方式一：BRAT（推荐，更新方便）

1. 在 Obsidian 社区插件中安装 [BRAT](https://github.com/TfTHacker/obsidian42-brat)；
2. 命令面板运行 `BRAT: Add Beta plugin`，粘贴仓库地址：
   `https://github.com/ChuanfuChen/obsidian-iwork-preview`；
3. 等待安装完成后，在「设置 → 第三方插件」中启用 **iWork Preview**。

### 方式二：手动安装

1. 从 [Releases](https://github.com/ChuanfuChen/obsidian-iwork-preview/releases) 下载最新的 `iwork-preview-1.3.2.zip`；
2. 解压得到 `iwork-preview/` 文件夹，放入仓库的 `.obsidian/plugins/` 目录，保证层级为：
   ```
   <你的仓库>/.obsidian/plugins/iwork-preview/
   ├── manifest.json
   ├── main.js
   └── styles.css
   ```
3. 重启 Obsidian（或在第三方插件列表刷新），启用 **iWork Preview**。

## 使用

打开 vault 里的 iWork 文件，默认进入本插件视图。

| 操作 | 方式 |
| --- | --- |
| 缩放 | 滚轮；工具栏 `+` / `−`；键盘 `+` / `-` |
| 适应窗口 | 工具栏最大化图标；键盘 `0` 或 `F` |
| 原始尺寸 | 工具栏扫描线图标；键盘 `1` |
| 平移 | 按住左键拖动 |
| 快速放大 | 双击画面（再双击回到适应窗口） |
| 切换 PDF 视图 | 工具栏文档图标（仅当存在可用 PDF 时出现） |
| 媒体面板 | 工具栏图片图标，或直接点击缩略图看大图 |
| 导出 | 工具栏下载图标，或在命令面板搜索 `iWork` |

命令面板提供四条命令：

- **导出当前 iWork 文件的封面图**
- **导出当前 iWork 文件的全部内嵌媒体**
- **打开 iWork 文件…**（模糊搜索整个仓库里的 iWork 文档；扩展名被其他插件占用时也可用）
- **运行诊断（检查插件目录与扩展名占用）**

导出的文件位于当前笔记同目录的 `_iWork-Exports/`，不会覆盖已有文件。

## 清晰度：上限在哪，怎么绕过去

### 一个硬事实

iWork 容器里 Apple 只写入**一张**位图封面（通常是 `preview.jpg`），常见尺寸就是 **724×1024**（A4 比例，约 0.74 MP）。这是文件格式里仅有的像素，不是插件渲染不力。把 724×1024 铺到 1400 像素宽的窗口，等于每个源像素摊到 2 个屏幕像素——物理上不可能变成高清，插值只能在"糊得均匀"和"糊得有棱角"之间选择。

### 插件在既有像素内做的事

| 改动 | 行为 | 收益 |
| --- | --- | --- |
| 按像素面积择优 | 解出所有封面候选（最多 8 个）的头部尺寸，取像素最多的一张 | 有些文档的 `QuickLook/Thumbnail.jpg` 反而更大，可直接提升一档 |
| 最多 3× 重采样 | canvas 高质量插值放大（长边 ≤3000px），替代浏览器对 `<img>` 的直接拉伸 | 724×1024 → 2117×3002，贴合 Retina 屏的物理像素 |
| 亮度锐化 | 1-2-1 分离卷积取高频，按强度叠加回亮度通道，6.4M 像素约 110ms | 文字边缘从"灰雾"变"实边" |
| 适应窗口限幅 2× | 宁可留白也不无限拉大 | 大屏上不再"越铺满越糊" |

### 真正清晰的办法：矢量 PDF

**同目录存在同名 PDF 时，插件会自动改用它做矢量渲染**（缩放不损失清晰度），这是绕开 724×1024 最实际的路径：

1. 在 Pages / Numbers / Keynote 里打开文档；
2. 「文件 → 导出为 → PDF」，图像质量选**最佳**；
3. 把 PDF 放到 vault 里与 `.pages` **同一目录、同一文件名**（仅扩展名不同）；
4. 重新打开那个 `.pages`，状态栏会标注「同名 PDF 矢量预览」。

不想自动切换，可在设置里关闭「优先使用同名 PDF」。

### 判断自己属于哪种情况

状态栏会如实标注，例如 `封面 preview.jpg（173 KB · 724×1024）`：

- **724×1024 这类小图**：已到格式上限，锐化只能改善观感，要真清晰只能走 PDF；
- **1400×1980、2048×1536 这类大图**：源图够大，当前渲染已接近 1:1 的最优状态；
- 出现「源图仅 xxx px，已重采样增强」：说明源图偏小，属于第一种情况。

## 设置

| 项 | 默认 | 说明 |
| --- | --- | --- |
| 高清重采样 | 开 | 用 canvas 高质量插值放大到最多 3×；关闭则直接显示原始位图 |
| 锐化强度 | 标准 | 关闭 / 轻 / 标准 / 强；仅在高清重采样开启时生效 |
| 优先使用同名 PDF | 开 | 同目录同名 PDF 存在时自动走矢量渲染 |
| 默认缩放方式 | 适应窗口 | 也可选原始尺寸 (100%) |
| 解析内嵌媒体 | 开 | 关闭后大文件首次加载更快 |
| 最多加载媒体数量 | 60 | 按体积从大到小取前 N 张 |
| 单条目解压上限 | 48 MB | 超过则跳过，防止内存失控 |

## 故障排查

### 1. 核对目录层级（最常见原因）

三个文件必须与 `manifest.json` **同层**：

```
<你的仓库>/.obsidian/plugins/iwork-preview/
├── manifest.json
├── main.js
└── styles.css
```

| 错误摆法 | Obsidian 表现 |
| --- | --- |
| 多套一层 `plugins/iwork-preview/iwork-preview/manifest.json` | 插件列表里看不到 |
| 少一层 `plugins/manifest.json` | 看不到 |
| 有 manifest 但缺 `main.js` | 能看到插件，点启用即**启用失败** |

判断技巧：**列表里能看到插件和描述，说明 manifest 已读到**；此时启用失败基本是 `main.js` 缺失或 `onload` 抛错。

### 2. 查看开发者控制台红字

桌面端按 `Cmd/Ctrl + Shift + I` → Console，搜索 `iwork` 或 `Failed to load plugin`，那行红字直接指向原因。

### 3. 运行内置诊断

命令面板运行 **`iWork Preview: 运行诊断`**，控制台会打印：

- 插件目录、`manifest.json` / `main.js` / `styles.css` 是否存在；
- 四个扩展名各自归属哪个插件；
- 当前文档的所有封面候选、像素尺寸、是否有矢量 PDF、内嵌媒体数；
- Obsidian 版本与当前设置。

### 4. 常见报错对照

| 控制台报错 | 原因 | 处理 |
| --- | --- | --- |
| `Cannot find module './main.js'` | `main.js` 不在插件目录 | 补齐 `main.js` |
| `Extension "pages" is already registered` | 另一插件占用该扩展名 | 本插件会自动跳过并弹通知；用「打开 iWork 文件…」命令打开，或禁用冲突插件 |
| `ENOENT: no such file ... manifest.json` | 层级错位 | 按上面结构重摆 |
| `requires a newer version` | Obsidian 低于 1.4.0 | 升级 Obsidian |
| 点文件仍弹系统应用 | 扩展名未被接管 | 先用「打开 iWork 文件…」命令确认插件本身是否正常 |

## 已知限制

- **新版文档只有首页封面**：2013 年之后的 iWork 正文是私有 IWA 格式（Snappy + protobuf），插件只能读取容器内的封面位图与内嵌媒体；
- 正文文字、表格公式、幻灯片内页无法读取，也不能在 Obsidian 内编辑 iWork 文档；
- 含视频的大型 Keynote 首次加载会占用较多内存，可调低「单条目解压上限」缓解；
- 需要完整预览或转 PDF 时，仍建议用 Pages / Numbers / Keynote 本体或系统 Quick Look。

## 原理

iWork 2013+ 容器结构（简化）：

```
报告.pages  (ZIP)
├── preview.jpg              ← 首页封面，插件优先读它
├── preview-micro.jpg        ← 极小缩略图（Finder / Spotlight 用）
├── QuickLook/Thumbnail.jpg  ← 备用缩略图
├── QuickLook/Preview.pdf    ← 部分旧版容器里是整篇 PDF
├── Index.zip                ← 正文：Index/Document.iwa（Snappy + protobuf）
├── Metadata/*.iwa           ← 文档元数据
└── Data/*.png|jpg            ← 文档内插入的图片、图表
```

实现上有两处不同于常规 ZIP 库的处理：

1. **自研 ZIP 目录解析**（`src/zip.ts`）：iWork 容器里 stored（method 0）与 deflate（method 8）混用，常见 ZIP 库的流式过滤接口遇到非 deflate 条目会抛错；这里直接解析中央目录、按需读取，并支持 ZIP64 扩展字段。
2. **按需加载**：媒体按体积从大到小、受总预算约束地解压；PDF 全文只在切换视图时才重新读取，避免大文件常驻内存。

## 开发与测试

```bash
npm install
npm run typecheck    # tsc 严格模式
npm run build        # 类型检查 + esbuild 生产构建 → main.js
npm test             # 解析层单测 + jsdom 冒烟测试
python3 tools/make-examples.py   # 重新生成 examples/ 下的示例容器
```

```
src/
  main.ts      插件入口：注册视图、扩展名、命令、设置
  view.ts      FileView：工具栏、缩放平移、媒体抽屉、PDF 视图、导出
  iwork.ts     容器解析（纯函数，可脱离 Obsidian 测试）
  imagesize.ts 图片头部尺寸解析（JPEG / PNG / GIF / WebP）
  zip.ts       ZIP 中央目录解析 + inflate
tests/
  run.mjs      解析层单测
  smoke.mjs    装载与渲染冒烟测试（jsdom 模拟 Obsidian）
examples/      三个示例容器（结构真实、正文占位，不能用 iWork 打开）
```

## 隐私

插件不发起任何网络请求，不读取 iWork 文件以外的内容；导出的文件只写入你指定的 vault 目录。

## 许可与作者

[MIT License](./LICENSE) © 2026 [ChuanfuChen](https://github.com/ChuanfuChen)

- 仓库：[ChuanfuChen/obsidian-iwork-preview](https://github.com/ChuanfuChen/obsidian-iwork-preview)
- 问题反馈：[Issues](https://github.com/ChuanfuChen/obsidian-iwork-preview/issues)

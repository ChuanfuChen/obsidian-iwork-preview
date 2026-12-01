# iWork Preview

![iwork-preview-cover](iwork-preview-cover.png)

**[简体中文](./README.zh-CN.md) · English**

Preview Apple iWork documents directly inside Obsidian: `.pages`, `.numbers`, `.key`, `.keynote`. Open a file to see its cover, zoom and pan, browse embedded media and export in one click. Fully local — no network requests, no uploads.

![Comparison: left is direct browser stretching, right is this plugin's 3× resampling plus luminance sharpening](./screenshots/cover-compare.png)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/version-1.3.2-orange.svg)](./manifest.json)
[![Obsidian](https://img.shields.io/badge/Obsidian-%E2%89%A5%201.4.0-5c64cc.svg)](https://obsidian.md)

---

## Features

| Capability | Details |
| --- | --- |
| Four extensions | `.pages`, `.numbers`, `.key`, `.keynote` |
| Cover preview | Automatically picks the largest cover candidate inside the container; adapts to light/dark themes |
| High-quality render | Up to 3× canvas resampling + luminance sharpening for a clearer zoomed view |
| Zoom & pan | Scroll-wheel zoom, drag to pan, double-click to zoom; status bar shows the real resolution and current scale |
| Vector PDF | A same-named PDF next to the iWork file (`report.pages` ↔ `report.pdf`) is preferred for vector rendering; embedded `Preview.pdf` in older containers can also be switched to and exported |
| Embedded media | Sidebar lists images inserted in the document; click to view a large preview, export one or all |
| Export | Cover, single media or all media go to `_iWork-Exports/` next to the note; duplicates get an auto suffix |
| Structure fallback | Without a preview image, the container's file structure is listed to help judge corruption |
| Diagnostics | One command prints plugin directory, core files, extension ownership and every cover candidate's resolution |
| Fully local | No network requests; all parsing happens in memory |

## Installation

### Option 1: BRAT (recommended, easy updates)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) from the Obsidian community plugins;
2. Run `BRAT: Add Beta plugin` in the command palette and paste:
   `https://github.com/ChuanfuChen/obsidian-iwork-preview`;
3. Once installed, enable **iWork Preview** under Settings → Community plugins.

### Option 2: Manual

1. Download the latest `iwork-preview-1.3.2.zip` from [Releases](https://github.com/ChuanfuChen/obsidian-iwork-preview/releases);
2. Extract the `iwork-preview/` folder into `.obsidian/plugins/` of your vault, so the layout is:
   ```
   <vault>/.obsidian/plugins/iwork-preview/
   ├── manifest.json
   ├── main.js
   └── styles.css
   ```
3. Restart Obsidian (or refresh the community plugin list) and enable **iWork Preview**.

## Usage

Opening an iWork file in your vault opens it in this plugin's view by default.

| Action | How |
| --- | --- |
| Zoom | Scroll wheel; toolbar `+` / `−`; keyboard `+` / `-` |
| Fit to window | Toolbar maximize icon; keyboard `0` or `F` |
| Actual size | Toolbar scanline icon; keyboard `1` |
| Pan | Drag with the left mouse button |
| Quick zoom | Double-click the canvas (double-click again to fit) |
| Switch to PDF view | Toolbar document icon (only shown when a usable PDF exists) |
| Media panel | Toolbar image icon, or click a thumbnail for a large preview |
| Export | Toolbar download icon, or search `iWork` in the command palette |

The command palette provides four commands:

- **Export the current iWork file's cover image**
- **Export all embedded media of the current iWork file**
- **Open iWork file…** (fuzzy-search every iWork document in the vault; works even when the extension mapping is occupied)
- **Run diagnostics (check plugin directory and extension occupancy)**

Exported files go to `_iWork-Exports/` next to the current note; existing files are never overwritten.

## Image quality: where the ceiling is, and how to get around it

### A hard fact

Inside an iWork container Apple writes only **one** bitmap cover (usually `preview.jpg`), commonly **724×1024** (A4 ratio, about 0.74 MP). That is all the pixels the format provides — it is not a rendering shortcoming of this plugin. Stretching 724×1024 across a 1400 px-wide window means every source pixel covers two screen pixels; it cannot physically become high-resolution. Interpolation can only choose between "evenly blurry" and "jaggedly blurry".

### What the plugin does within those pixels

| Change | Behavior | Benefit |
| --- | --- | --- |
| Largest-candidate selection | Reads the header size of up to 8 cover candidates and keeps the largest | Some documents ship a bigger `QuickLook/Thumbnail.jpg`, which lifts the clarity a notch |
| Up to 3× resampling | High-quality canvas interpolation (long edge ≤ 3000 px) instead of direct `<img>` stretching | 724×1024 → 2117×3002, matching Retina physical pixels |
| Luminance sharpening | 1-2-1 separable convolution extracts high frequency and blends it back by strength; ~110 ms for 6.4 MP | Text edges go from a gray haze to a crisp edge |
| Fit cap at 2× | Prefers whitespace over endless upscaling | No more "the more it fills, the blurrier it gets" on large screens |

### The real fix: a vector PDF

**When a same-named PDF sits next to the file, the plugin switches to its vector rendering automatically** (sharp at any zoom). This is the most practical way around the 724×1024 ceiling:

1. Open the document in Pages / Numbers / Keynote;
2. File → Export To → PDF, with image quality set to **Best**;
3. Place the PDF in the same vault folder with the **same filename** (only the extension differs);
4. Reopen the `.pages` file — the status bar will show "sidecar PDF vector preview".

To opt out of automatic switching, disable "Prefer sidecar PDF" in settings.

### Which situation are you in?

The status bar shows the real cover, e.g. `封面 preview.jpg（173 KB · 724×1024）`:

- **Small images like 724×1024**: already at the format ceiling; sharpening only improves the look. A genuinely sharp view requires a PDF.
- **Large images like 1400×1980 / 2048×1536**: the source is large enough; the current render is close to 1:1 optimal.
- The notice "source image only xxx px, resampled and enhanced" means the source is small — the first case.

## Settings

| Option | Default | Description |
| --- | --- | --- |
| HD resampling | On | High-quality canvas interpolation up to 3×; off shows the raw bitmap directly |
| Sharpening strength | Standard | Off / Light / Standard / Strong; applies only when HD resampling is on |
| Prefer sidecar PDF | On | Switch to a same-named PDF for vector rendering when present |
| Default zoom | Fit to window | Or Actual size (100%) |
| Parse embedded media | On | Turn off to speed up first load of large files |
| Max media loaded | 60 | Keep the N largest by size |
| Per-entry decompression limit | 48 MB | Skip entries above this to prevent memory pressure |

## Troubleshooting

### 1. Check the folder layout (most common cause)

The three files must sit at the same level as `manifest.json`:

```
<vault>/.obsidian/plugins/iwork-preview/
├── manifest.json
├── main.js
└── styles.css
```

| Wrong layout | Obsidian behavior |
| --- | --- | |
| One extra layer: `plugins/iwork-preview/iwork-preview/manifest.json` | The plugin does not appear in the list |
| Missing layer: `plugins/manifest.json` | Not visible |
| manifest present but `main.js` missing | The plugin shows, but enabling fails immediately |

Rule of thumb: **if the plugin appears with a description, the manifest was read**; an enable failure then means `main.js` is missing or `onload` threw.

### 2. Read the console error

On desktop press `Cmd/Ctrl + Shift + I` → Console, search `iwork` or `Failed to load plugin`. That red line points to the cause.

### 3. Run built-in diagnostics

Run **`iWork Preview: 运行诊断`** from the command palette; the console prints:

- Plugin directory and whether `manifest.json` / `main.js` / `styles.css` exist;
- Which plugin owns each of the four extensions;
- Every cover candidate of the current document, its pixel size, vector PDF availability and media count;
- Obsidian version and current settings.

### 4. Common errors

| Console error | Cause | Fix |
| --- | --- | --- |
| `Cannot find module './main.js'` | `main.js` is not in the plugin folder | Restore `main.js` |
| `Extension "pages" is already registered` | Another plugin owns the extension | This plugin skips it and notifies; open the file via the "Open iWork file…" command, or disable the conflicting plugin |
| `ENOENT: no such file ... manifest.json` | Wrong folder layout | Rearrange per the layout above |
| `requires a newer version` | Obsidian is below 1.4.0 | Upgrade Obsidian |
| Opening a file still launches the system app | The extension is not taken over | First use the "Open iWork file…" command to confirm the plugin itself works |

## Known limitations

- **Newer documents show only the first cover**: post-2013 iWork body text is the private IWA format (Snappy + protobuf); this plugin reads only the cover bitmap and embedded media in the container.
- Body text, spreadsheet formulas and slide pages cannot be read; documents cannot be edited inside Obsidian.
- Large Keynote decks with videos may use noticeable memory on first load; lower the per-entry decompression limit to mitigate.
- For a full preview or PDF conversion, use Pages / Numbers / Keynote themselves or system Quick Look.

## How it works

iWork 2013+ container (simplified):

```
report.pages  (ZIP)
├── preview.jpg              ← First-page cover, read first
├── preview-micro.jpg        ← Tiny thumbnail (Finder / Spotlight)
├── QuickLook/Thumbnail.jpg  ← Backup thumbnail
├── QuickLook/Preview.pdf    ← Whole-document PDF in some older containers
├── Index.zip                ← Body: Index/Document.iwa (Snappy + protobuf)
├── Metadata/*.iwa           ← Document metadata
└── Data/*.png|jpg            ← Inserted images and charts
```

Two implementation choices differ from a generic ZIP library:

1. **Custom ZIP central-directory parsing** (`src/zip.ts`): iWork containers mix stored (method 0) and deflate (method 8) entries; the streaming filter of common ZIP libraries throws on non-deflate entries. This parser reads the central directory directly, reads on demand, and handles ZIP64 extra fields.
2. **On-demand loading**: media is decompressed largest-first under a total budget; the full PDF is only read when the PDF view is switched to, so large files do not stay resident.

## Development & tests

```bash
npm install
npm run typecheck    # strict tsc
npm run build        # typecheck + esbuild production build → main.js
npm test             # parser unit tests + jsdom smoke tests
python3 tools/make-examples.py   # regenerate the example containers under examples/
```

```
src/
  main.ts      Plugin entry: register view, extensions, commands, settings
  view.ts      FileView: toolbar, zoom/pan, media drawer, PDF view, export
  iwork.ts     Container parsing (pure functions, testable without Obsidian)
  imagesize.ts Header size parsing (JPEG / PNG / GIF / WebP)
  zip.ts       ZIP central-directory parsing + inflate
tests/
  run.mjs      Parser unit tests
  smoke.mjs    Load-and-render smoke tests (jsdom simulating Obsidian)
examples/      Three example containers (real structure, placeholder body; cannot be opened in iWork)
```

## Privacy

The plugin makes no network requests and reads nothing outside the iWork file; exports are written only to the vault folder you specify.

## License & author

[MIT License](./LICENSE) © 2026 [ChuanfuChen](https://github.com/ChuanfuChen)

- Repository: [ChuanfuChen/obsidian-iwork-preview](https://github.com/ChuanfuChen/obsidian-iwork-preview)
- Issues: [ChuanfuChen/obsidian-iwork-preview/issues](https://github.com/ChuanfuChen/obsidian-iwork-preview/issues)

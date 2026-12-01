#!/usr/bin/env python3
"""生成三个用于验证插件的示例 iWork 容器。

注意：这些文件只是"结构真实、内容占位"的容器，用于验证插件的解析与渲染，
并不是 Apple Pages/Numbers/Keynote 真正导出的文档，不能用 iWork 打开。

结构模拟（与真实 iWork 2013+ 容器一致）：
    示例.pages
    ├── preview.jpg          首屏封面（插件渲染的就是它）
    ├── preview-micro.jpg    极小缩略图（Spotlight / Finder 用）
    ├── Index.zip
    │   └── Index/Document.iwa
    ├── Metadata/Document.iwa
    └── Data/figure-1.png …  内嵌图片
"""

from __future__ import annotations

import io
import os
import sys
import zipfile

from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "examples")

CJK_FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/truetype/arphic/uming.ttc",
]
CJK_BOLD_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/truetype/arphic/uming.ttc",
]


def pick(paths: list[str], fallback: str) -> str:
    for p in paths:
        if os.path.exists(p):
            return p
    return fallback


FONT_REG = pick(CJK_FONT_CANDIDATES, "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
FONT_BOLD = pick(CJK_BOLD_CANDIDATES, "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")

INK = (28, 32, 38)
MUTED = (110, 118, 128)
ACCENT = (229, 154, 52)  # Pages 橙


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)


def draw_text(draw: ImageDraw.ImageDraw, xy, text, size, color, bold=False, anchor="la"):
    draw.text(xy, text, font=font(size, bold), fill=color, anchor=anchor)


def make_pages_cover(path: str, width: int = 1400, height: int = 1980) -> None:
    img = Image.new("RGB", (width, height), "white")
    d = ImageDraw.Draw(img)

    d.rectangle([0, 0, width, 10], fill=ACCENT)

    m = 130
    draw_text(d, (m, 120), "RESEARCH REPORT · 2026", 26, MUTED)
    draw_text(d, (m, 170), "电离层建模与空间天气监测", 72, INK, bold=True)
    draw_text(d, (m, 268), "年度研究进展报告", 44, MUTED)

    d.line([m, 340, width - m, 340], fill=(226, 229, 233), width=2)

    draw_text(d, (m, 400), "摘要", 34, INK, bold=True)

    paragraphs = [
        "本文总结了过去一年在电离层建模与空间天气监测方面的研究进展，重点讨论了基于 GNSS 观测的",
        "反演方法与数据同化框架的改进。结果表明，采用改进后的同化方案后，电子密度剖面的均方根误差",
        "下降了约 18%，对突发电离层扰动的响应时间缩短至 15 分钟以内。",
        "",
        "报告同时梳理了下一阶段的工作重点：扩展到低纬地区的多站联合观测，并将机器学习方法引入",
        "短期预报流程，以提升对电离层闪烁事件的预警能力。",
    ]
    y = 460
    for line in paragraphs:
        if line:
            draw_text(d, (m, y), line, 28, (60, 66, 74))
        y += 52

    # 数据表格
    table_top = y + 60
    cols = [m, m + 430, m + 780]
    rows = [
        ("指标", "改进前", "改进后"),
        ("电子密度 RMSE", "1.42 TECU", "1.16 TECU"),
        ("扰动响应时间", "28 min", "15 min"),
        ("数据覆盖率", "86%", "94%"),
    ]
    row_h = 74
    for i, row in enumerate(rows):
        top = table_top + i * row_h
        if i == 0:
            d.rectangle([m, top, width - m, top + row_h], fill=(247, 243, 236))
        d.line([m, top + row_h, width - m, top + row_h], fill=(226, 229, 233), width=1)
        for j, cell in enumerate(row):
            draw_text(
                d,
                (cols[j] + 22, top + row_h / 2),
                cell,
                27,
                INK if i else (120, 100, 70),
                bold=(i == 0),
                anchor="lm",
            )
    d.rectangle([m, table_top, width - m, table_top + row_h * len(rows)], outline=(226, 229, 233), width=2)

    # 页脚
    d.line([m, height - 130, width - m, height - 130], fill=(238, 240, 243), width=1)
    draw_text(d, (m, height - 100), "第 1 页 · 共 12 页", 22, MUTED)
    draw_text(d, (width - m, height - 100), "Ionosphere & Space Weather Group", 22, MUTED, anchor="ra")

    img.save(path, "JPEG", quality=88, optimize=True)


def make_numbers_cover(path: str, width: int = 1500, height: int = 1120) -> None:
    img = Image.new("RGB", (width, height), "white")
    d = ImageDraw.Draw(img)

    d.rectangle([0, 0, width, 10], fill=(58, 157, 93))  # Numbers 绿

    m = 90
    draw_text(d, (m, 70), "2026 年度科研经费预算与支出", 56, INK, bold=True)
    draw_text(d, (m, 150), "单位：万元 · 截至 2026-11-15", 26, MUTED)

    headers = ["科目", "预算", "已支出", "执行率", "备注"]
    rows = [
        ["设备采购", "12.00", "9.84", "82%", "含工作站"],
        ["实验材料", "6.50", "5.12", "79%", "—"],
        ["差旅与会议", "4.00", "3.06", "77%", "国内 6 次"],
        ["出版与版面", "2.50", "1.90", "76%", "SCI 3 篇"],
        ["劳务与咨询", "3.00", "1.42", "47%", "学生助研"],
        ["合计", "26.00", "21.34", "82%", ""],
    ]
    col_x = [m, m + 330, m + 520, m + 720, m + 900, width - m]
    top = 230
    row_h = 78

    d.rectangle([m, top, width - m, top + row_h], fill=(232, 243, 236))
    for j, h in enumerate(headers):
        draw_text(d, (col_x[j] + 18, top + row_h / 2), h, 26, (30, 90, 50), bold=True, anchor="lm")

    for i, row in enumerate(rows):
        rtop = top + (i + 1) * row_h
        if i == len(rows) - 1:
            d.rectangle([m, rtop, width - m, rtop + row_h], fill=(250, 250, 250))
        d.line([m, rtop + row_h, width - m, rtop + row_h], fill=(228, 232, 236), width=1)
        for j, cell in enumerate(row):
            draw_text(
                d,
                (col_x[j] + 18, rtop + row_h / 2),
                cell,
                25,
                INK,
                bold=(i == len(rows) - 1),
                anchor="lm",
            )
    for x in col_x[1:-1]:
        d.line([x, top, x, top + row_h * (len(rows) + 1)], fill=(232, 236, 240), width=1)
    d.rectangle([m, top, width - m, top + row_h * (len(rows) + 1)], outline=(214, 222, 228), width=2)

    # 迷你柱状图
    chart_top = 830
    chart_h = 96
    values = [9.84, 5.12, 3.06, 1.90, 1.42]
    labels = ["设备", "材料", "差旅", "出版", "劳务"]
    bar_w = 92
    gap = 46
    base_x = m
    for i, v in enumerate(values):
        h = int(chart_h * v / 10.0)
        x = base_x + i * (bar_w + gap)
        d.rectangle([x, chart_top + chart_h - h, x + bar_w, chart_top + chart_h], fill=(58, 157, 93))
        draw_text(d, (x + bar_w / 2, chart_top + chart_h + 8), labels[i], 22, MUTED, anchor="ma")
        draw_text(d, (x + bar_w / 2, chart_top - 12), f"{v}", 20, (58, 157, 93), anchor="ms")

    img.save(path, "JPEG", quality=88, optimize=True)


def make_keynote_cover(path: str, width: int = 1600, height: int = 900) -> None:
    img = Image.new("RGB", (width, height), (10, 26, 48))
    d = ImageDraw.Draw(img)

    # 垂直渐变 + 若干装饰点阵
    top = (11, 30, 56)
    bottom = (22, 74, 118)
    for y in range(height):
        t = y / height
        d.line(
            [(0, y), (width, y)],
            fill=(
                int(top[0] + (bottom[0] - top[0]) * t),
                int(top[1] + (bottom[1] - top[1]) * t),
                int(top[2] + (bottom[2] - top[2]) * t),
            ),
        )

    # 右侧装饰：同心圆 + 经向弧线（形似轨道/经纬网），不与标题文字重叠
    cx, cy = 1250, 430
    for radius in (150, 225, 300, 375):
        d.ellipse(
            [cx - radius, cy - radius, cx + radius, cy + radius],
            outline=(32, 74, 116),
            width=2,
        )
    for k in range(-3, 4):
        x = cx + k * 92
        d.arc([x - 52, cy - 375, x + 52, cy + 375], 0, 360, fill=(26, 64, 102), width=1)

    # 中心光点
    d.ellipse([cx - 5, cy - 5, cx + 5, cy + 5], fill=(120, 190, 245))
    d.ellipse([cx - 14, cy - 14, cx + 14, cy + 14], outline=(70, 130, 180), width=2)

    d.rectangle([0, 0, width, 8], fill=(76, 158, 235))

    draw_text(d, (110, 250), "空间天气监测的", 84, (255, 255, 255), bold=True)
    draw_text(d, (110, 352), "数据同化方法", 84, (255, 255, 255), bold=True)
    d.line([110, 470, 470, 470], fill=(76, 158, 235), width=6)
    draw_text(d, (110, 512), "2026 年度研究进展汇报", 40, (190, 208, 226))
    draw_text(d, (110, 810), "Ionosphere & Space Weather Group", 26, (140, 165, 190))
    draw_text(d, (width - 110, 810), "01 / 24", 26, (140, 165, 190), anchor="ra")

    img.save(path, "JPEG", quality=90, optimize=True)


def make_thumbnail(src: str, dst: str, size: int = 320) -> None:
    with Image.open(src) as im:
        im.thumbnail((size, size))
        im.convert("RGB").save(dst, "JPEG", quality=80)


def build_container(target: str, preview: str, extra: dict[str, bytes] | None = None) -> None:
    inner = io.BytesIO()
    with zipfile.ZipFile(inner, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("Index/Document.iwa", b"\x00iwa-stub")
        z.writestr("Index/Metadata.iwa", b"\x00meta-stub")

    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        # 封面按 stored 写入，与 Apple 的容器习惯一致
        z.write(preview, "preview.jpg", compress_type=zipfile.ZIP_STORED)
        z.write(preview, "preview-micro.jpg", compress_type=zipfile.ZIP_STORED)
        z.writestr("QuickLook/Thumbnail.jpg", open(preview, "rb").read(), compress_type=zipfile.ZIP_STORED)
        z.writestr("Index.zip", inner.getvalue())
        z.writestr("Metadata/Document.iwa", b"\x00doc-stub")
        for name, data in (extra or {}).items():
            z.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED)


def make_figure(path: str, w: int = 640, h: int = 400, color=(58, 130, 190)) -> None:
    img = Image.new("RGB", (w, h), (248, 250, 252))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, w, 6], fill=color)
    # 折线图
    pts = [(60, 300), (150, 250), (240, 280), (330, 190), (420, 210), (510, 120), (590, 150)]
    d.line(pts, fill=color, width=5, joint="curve")
    for p in pts:
        d.ellipse([p[0] - 7, p[1] - 7, p[0] + 7, p[1] + 7], fill=color)
    d.line([(60, 340), (590, 340)], fill=(200, 208, 216), width=2)
    draw_text(d, (60, 40), "TEC anomaly series", 26, (60, 66, 74))
    img.save(path, "PNG")


def main() -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    work = os.path.join(OUT_DIR, ".work")
    os.makedirs(work, exist_ok=True)

    pages_cover = os.path.join(work, "pages.jpg")
    numbers_cover = os.path.join(work, "numbers.jpg")
    keynote_cover = os.path.join(work, "keynote.jpg")
    fig1 = os.path.join(work, "figure-1.png")
    fig2 = os.path.join(work, "figure-2.png")

    make_pages_cover(pages_cover)
    make_numbers_cover(numbers_cover)
    make_keynote_cover(keynote_cover)
    make_figure(fig1, color=(58, 130, 190))
    make_figure(fig2, color=(229, 154, 52))

    pages_target = os.path.join(OUT_DIR, "示例-Pages-研究报告.pages")
    numbers_target = os.path.join(OUT_DIR, "示例-Numbers-预算表.numbers")
    keynote_target = os.path.join(OUT_DIR, "示例-Keynote-汇报.key")

    build_container(pages_target, pages_cover, {
        "Data/figure-1.png": open(fig1, "rb").read(),
        "Data/figure-2.png": open(fig2, "rb").read(),
    })
    build_container(numbers_target, numbers_cover, {
        "Data/chart.png": open(fig1, "rb").read(),
    })
    build_container(keynote_target, keynote_cover, {
        "Data/slide-bg.png": open(fig2, "rb").read(),
    })

    for f in (pages_target, numbers_target, keynote_target):
        print(f"{os.path.basename(f):40s} {os.path.getsize(f) / 1024:8.1f} KB")

    return 0


if __name__ == "__main__":
    sys.exit(main())

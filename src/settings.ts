import { App, PluginSettingTab, Setting } from "obsidian";
import type IworkPreviewPlugin from "./main";

export interface IworkSettings {
  /** 是否解析并展示容器内的内嵌图片 */
  loadEmbeddedMedia: boolean;
  /** 最多加载多少张内嵌图片 */
  maxMediaCount: number;
  /** 单个条目允许解压的上限（MB） */
  maxFileSizeMB: number;
  /** 打开文件时的默认缩放方式 */
  defaultFit: "fit" | "actual";
  /** 是否对封面做高质量重采样（放大时更清晰） */
  enhancePreview: boolean;
  /** 锐化强度（仅在高清重采样开启时生效） */
  sharpenStrength: SharpenStrength;
  /** 同目录存在同名 PDF 时，优先用 PDF 的矢量渲染 */
  preferSidecarPdf: boolean;
}

export type SharpenStrength = "off" | "light" | "standard" | "strong";

export const DEFAULT_SETTINGS: IworkSettings = {
  loadEmbeddedMedia: true,
  maxMediaCount: 60,
  maxFileSizeMB: 48,
  defaultFit: "fit",
  enhancePreview: true,
  sharpenStrength: "standard",
  preferSidecarPdf: true,
};

export class IworkSettingTab extends PluginSettingTab {
  private plugin: IworkPreviewPlugin;

  constructor(app: App, plugin: IworkPreviewPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "iWork Preview 设置" });

    new Setting(containerEl)
      .setName("默认缩放方式")
      .setDesc("打开文件时，封面图是否自动铺满预览区域。")
      .addDropdown((drop) =>
        drop
          .addOption("fit", "适应窗口")
          .addOption("actual", "原始尺寸 (100%)")
          .setValue(this.plugin.settings.defaultFit)
          .onChange(async (value) => {
            this.plugin.settings.defaultFit = value === "actual" ? "actual" : "fit";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("高清重采样")
      .setDesc("把封面预放大到最多 3×（长边不超过 3000px）并做亮度锐化，替代浏览器直接拉伸，放大浏览时明显更清晰。关闭则直接使用容器内的原始位图。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enhancePreview).onChange(async (value) => {
          this.plugin.settings.enhancePreview = value;
          await this.plugin.saveSettings();
          this.app.workspace.getLeavesOfType("iwork-preview-view").forEach((leaf) => {
            const view = leaf.view as { refresh?: () => void };
            view.refresh?.();
          });
        })
      );

    new Setting(containerEl)
      .setName("锐化强度")
      .setDesc("对重采样后的封面做亮度锐化，让文字边缘更硬挺。依赖「高清重采样」，关闭重采样时此项无效。")
      .addDropdown((drop) =>
        drop
          .addOption("off", "关闭")
          .addOption("light", "轻")
          .addOption("standard", "标准")
          .addOption("strong", "强")
          .setValue(this.plugin.settings.sharpenStrength)
          .onChange(async (value) => {
            this.plugin.settings.sharpenStrength = value as SharpenStrength;
            await this.plugin.saveSettings();
            this.app.workspace.getLeavesOfType("iwork-preview-view").forEach((leaf) => {
              const view = leaf.view as { refresh?: () => void };
              view.refresh?.();
            });
          })
      );

    new Setting(containerEl)
      .setName("优先使用同名 PDF")
      .setDesc("如果文档旁边存在同名 PDF（例如 报告.pages 与 报告.pdf），自动改用 PDF 的矢量渲染——缩放不损失清晰度，是绕开 724×1024 位图上限的最实际办法。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.preferSidecarPdf).onChange(async (value) => {
          this.plugin.settings.preferSidecarPdf = value;
          await this.plugin.saveSettings();
          this.app.workspace.getLeavesOfType("iwork-preview-view").forEach((leaf) => {
            const view = leaf.view as { refresh?: () => void };
            view.refresh?.();
          });
        })
      );

    new Setting(containerEl)
      .setName("解析内嵌媒体")
      .setDesc("iWork 文档里插入的图片会被列在右侧媒体面板，可直接预览或导出。关闭可加快大文件首次加载。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.loadEmbeddedMedia).onChange(async (value) => {
          this.plugin.settings.loadEmbeddedMedia = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("最多加载的媒体数量")
      .setDesc("按文件体积从大到小取前 N 张，避免超大文档占用过多内存。")
      .addSlider((slider) =>
        slider
          .setLimits(0, 200, 10)
          .setValue(this.plugin.settings.maxMediaCount)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.maxMediaCount = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("单条目解压上限 (MB)")
      .setDesc("超过该体积的单个内嵌资源会被跳过，防止内存占用失控。")
      .addSlider((slider) =>
        slider
          .setLimits(8, 160, 8)
          .setValue(this.plugin.settings.maxFileSizeMB)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.maxFileSizeMB = value;
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "说明：iWork 正文采用 Apple 私有的 IWA（Snappy + protobuf）格式，本插件读取的是容器内的封面预览图与内嵌媒体，因此显示的是文档首页的缩略图，而非可编辑的正文内容。清晰度的物理上限由 Apple 写入容器的 preview.jpg 决定，插件会自动挑选容器内像素最多的那张，并在状态栏标注其真实分辨率。",
    });
  }
}

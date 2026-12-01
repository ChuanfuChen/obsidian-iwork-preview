import { App, FuzzySuggestModal, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { IWORK_EXTENSIONS } from "./iwork";
import { DEFAULT_SETTINGS, IworkSettingTab, IworkSettings } from "./settings";
import { IworkView, VIEW_TYPE_IWORK } from "./view";

class IworkFileSuggest extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private files: TFile[],
    private onChoose: (file: TFile) => void
  ) {
    super(app);
    this.setPlaceholder("选择一个 iWork 文件（.pages / .numbers / .key）");
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(item: TFile): string {
    return item.path;
  }

  onChooseItem(item: TFile): void {
    this.onChoose(item);
  }
}

export default class IworkPreviewPlugin extends Plugin {
  settings: IworkSettings = { ...DEFAULT_SETTINGS };
  /** 被其他插件占用、未能接管的扩展名 */
  private conflicts: string[] = [];

  async onload(): Promise<void> {
    // 任何单点失败都不应该让整个插件"启用失败"：逐段保护，最后统一汇报。
    try {
      await this.loadSettings();
    } catch (error) {
      console.error("[iWork Preview] 读取设置失败，使用默认值", error);
    }

    this.conflicts = this.registerCore();

    try {
      this.addSettingTab(new IworkSettingTab(this.app, this));
    } catch (error) {
      console.error("[iWork Preview] 注册设置面板失败", error);
    }

    this.registerCommands();

    try {
      this.registerEvent(
        this.app.vault.on("modify", (file) => {
          if (!(file instanceof TFile)) return;
          if (!IWORK_EXTENSIONS.includes(file.extension.toLowerCase())) return;
          this.refreshViews(file);
        })
      );
    } catch (error) {
      console.error("[iWork Preview] 注册文件变更监听失败", error);
    }

    const active = IWORK_EXTENSIONS.filter((ext) => !this.conflicts.includes(ext))
      .map((ext) => "." + ext)
      .join(", ");
    console.info(
      `[iWork Preview] v${this.manifest.version} 已加载｜目录：${this.manifest.dir ?? "?"}｜接管扩展名：${active || "无"}`
    );

    if (this.conflicts.length > 0) {
      new Notice(
        `iWork Preview：扩展名 ${this.conflicts.map((e) => "." + e).join("、")} 已被其他插件占用，` +
          `点击这些文件不会进入本插件。可用命令「打开 iWork 文件…」手动打开。`,
        12000
      );
    }
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_IWORK);
  }

  /** 注册视图与扩展名；冲突时跳过而不是抛错 */
  private registerCore(): string[] {
    try {
      this.registerView(VIEW_TYPE_IWORK, (leaf: WorkspaceLeaf) => new IworkView(leaf, this));
    } catch (error) {
      console.error("[iWork Preview] 注册视图失败", error);
    }

    const conflicts: string[] = [];
    for (const ext of IWORK_EXTENSIONS) {
      try {
        this.registerExtensions([ext], VIEW_TYPE_IWORK);
      } catch (error) {
        conflicts.push(ext);
        console.warn(`[iWork Preview] 扩展名 .${ext} 未能注册（可能已被其他插件占用）`, error);
      }
    }
    return conflicts;
  }

  private registerCommands(): void {
    this.addCommand({
      id: "export-iwork-cover",
      name: "导出当前 iWork 文件的封面图",
      checkCallback: (checking: boolean) => {
        const view = this.activeView();
        if (!view) return false;
        if (!checking) void view.exportPreview();
        return true;
      },
    });

    this.addCommand({
      id: "export-iwork-media",
      name: "导出当前 iWork 文件的全部内嵌媒体",
      checkCallback: (checking: boolean) => {
        const view = this.activeView();
        if (!view) return false;
        if (!checking) void view.exportAllMedia();
        return true;
      },
    });

    this.addCommand({
      id: "open-iwork-file",
      name: "打开 iWork 文件…",
      callback: () => {
        const files = this.app.vault
          .getFiles()
          .filter((file) => IWORK_EXTENSIONS.includes(file.extension.toLowerCase()));
        if (files.length === 0) {
          new Notice("当前仓库里没有找到 .pages / .numbers / .key 文件");
          return;
        }
        new IworkFileSuggest(this.app, files, (file) => void this.openIwork(file)).open();
      },
    });

    this.addCommand({
      id: "iwork-diagnostics",
      name: "运行诊断（检查插件目录与扩展名占用）",
      callback: () => this.diagnose(),
    });
  }

  /**
   * 强制用本插件视图打开文件。
   * 即使扩展名被别的插件占用，命令入口依然可用（不依赖扩展名映射）。
   */
  private async openIwork(file: TFile): Promise<void> {
    const leaf = this.app.workspace.getLeaf("tab");
    try {
      await leaf.setViewState({
        type: VIEW_TYPE_IWORK,
        state: { file: file.path },
        active: true,
      });
    } catch (error) {
      console.warn("[iWork Preview] 用插件视图打开失败，回退到 openFile", error);
      try {
        await leaf.openFile(file, { active: true });
      } catch (fallbackError) {
        new Notice(`打不开 ${file.path}：${String(fallbackError)}`);
      }
    }
  }

  private activeView(): IworkView | null {
    return this.app.workspace.getActiveViewOfType(IworkView);
  }

  private refreshViews(file: TFile): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_IWORK)) {
      const view = leaf.view;
      if (view instanceof IworkView && view.currentPath === file.path) {
        window.setTimeout(() => {
          if (view.currentPath === file.path) void view.onLoadFile(file);
        }, 300);
      }
    }
  }

  /** 把关键环境信息打到开发者控制台，用于排查"启用失败 / 打不开" */
  private async diagnose(): Promise<void> {
    const dir = this.manifest.dir ?? "(manifest.dir 未提供)";
    const adapter = this.app.vault.adapter;
    const files: Record<string, string> = {};
    for (const name of ["manifest.json", "main.js", "styles.css"]) {
      try {
        files[name] = (await adapter.exists(`${dir}/${name}`)) ? "存在" : "缺失";
      } catch (error) {
        files[name] = `检查失败：${String(error)}`;
      }
    }

    const viewRegistry = (
      this.app as unknown as { viewRegistry?: { typeByExtension?: Record<string, string> } }
    ).viewRegistry;
    const map = viewRegistry?.typeByExtension ?? {};
    const owners: Record<string, string> = {};
    for (const ext of IWORK_EXTENSIONS) {
      owners[`.` + ext] = map[ext] ?? "（未注册）";
    }

    const report = {
      插件版本: this.manifest.version,
      插件目录: dir,
      核心文件: files,
      扩展名归属: owners,
      本插件视图: VIEW_TYPE_IWORK,
      已打开的iWork视图: this.app.workspace.getLeavesOfType(VIEW_TYPE_IWORK).length,
      Obsidian版本: (this.app as unknown as { appVersion?: string }).appVersion ?? "（未暴露）",
      设置: this.settings,
      当前文档: this.activeView()?.documentInfo ?? "（没有打开的 iWork 文件）",
    };

    console.info("[iWork Preview] 诊断报告", report);
    new Notice("诊断报告已打印到开发者控制台：桌面端 Ctrl/Cmd + Shift + I → Console", 10000);
  }

  async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as Partial<IworkSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(data ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}

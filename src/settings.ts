import { App, PluginSettingTab, SettingDefinition, SettingDefinitionItem, normalizePath } from "obsidian";
import AnyViewerPlugin from "./main";
import { t } from "./i18n";

export type AttachmentLocation = "obsidian" | "current" | "custom";

/** Format toggles that change which extensions the plugin claims — a change
 *  re-syncs the registry immediately (see main.ts applyFormatToggles). */
const FORMAT_REGISTRATION_KEYS = new Set(["enableDocx", "enableSheet", "enablePptx", "enableHtml", "enableIwork"]);

export interface AnyViewerSettings {
  /** UI language: auto (follow Obsidian) / zh / en. */
  language: "auto" | "zh" | "en";
  /** Where pasted/dropped/inserted files are saved. */
  attachmentLocation: AttachmentLocation;
  customAttachmentPath: string;
  /** Intercept non-image file pastes into the editor. */
  interceptPaste: boolean;
  /** Intercept external file drops into the editor. */
  interceptDrop: boolean;
  /** Also intercept images (otherwise leave them to Obsidian). */
  interceptImages: boolean;

  enableDocx: boolean;
  enableSheet: boolean;
  enablePptx: boolean;
  enableHtml: boolean;
  /** v0.8 G1: render .txt inline (off → Obsidian's bare editor / card). */
  /** v0.8 G1: render .txt inline (off → Obsidian's bare editor / card). */
  enableText: boolean;
  /** Apple iWork family (.pages/.key/.numbers) — one toggle, three renderers. */
  enableIwork: boolean;
  /** Zebra row banding for spreadsheet-like renders (.xlsx/.numbers). Default off. */
  tableStripe: boolean;
  /** Show a file card for any other extension. */
  enableFallbackCard: boolean;

  /** Max height (px) of inline embeds before they scroll. */
  embedMaxHeight: number;
  /** Show a filename header bar above embeds. */
  showEmbedHeader: boolean;
  /** Allow scripts inside sandboxed HTML files. */
  htmlAllowScripts: boolean;
}

export const DEFAULT_SETTINGS: AnyViewerSettings = {
  language: "auto",
  attachmentLocation: "obsidian",
  customAttachmentPath: "attachments",
  interceptPaste: true,
  interceptDrop: true,
  interceptImages: false,
  enableDocx: true,
  enableSheet: true,
  enablePptx: true,
  enableHtml: true,
  enableText: true,
  enableIwork: false,
  tableStripe: false,
  enableFallbackCard: true,
  embedMaxHeight: 420,
  showEmbedHeader: true,
  htmlAllowScripts: true,
};

/**
 * Declarative settings (Obsidian 1.13+): definitions feed both rendering and
 * the settings search index. Control values are persisted via
 * getControlValue/setControlValue on this tab.
 */
export class AnyViewerSettingTab extends PluginSettingTab {
  plugin: AnyViewerPlugin;

  constructor(app: App, plugin: AnyViewerPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const T = t(this.plugin.settings);
    type SettingsKey = keyof AnyViewerSettings;
    /** Keys holding a boolean setting — keeps toggle() call sites honest. */
    type BooleanKey = { [K in SettingsKey]: AnyViewerSettings[K] extends boolean ? K : never }[SettingsKey];
    const toggle = (
      key: BooleanKey,
      name: string,
      desc?: string
    ): SettingDefinition => ({
      name,
      desc,
      // The REAL default, not a hardcoded false — a reset through the
      // declarative framework must land on DEFAULT_SETTINGS (most toggles
      // default to true).
      control: { type: "toggle", key, defaultValue: DEFAULT_SETTINGS[key] },
    });

    return [
      {
        name: T.settingsLanguage,
        desc: T.settingsLanguageDesc,
        control: {
          type: "dropdown",
          key: "language",
          defaultValue: "auto",
          options: { auto: "Auto / 自动", zh: "中文", en: "English" },
        },
      },

      {
        type: "group",
        heading: T.settingsInsert,
        items: [
          {
            name: T.settingsAttachmentLocation,
            desc: T.settingsAttachmentLocationDesc,
            control: {
              type: "dropdown",
              key: "attachmentLocation",
              defaultValue: "obsidian",
              options: {
                obsidian: T.settingsLocObsidian,
                current: T.settingsLocCurrent,
                custom: T.settingsLocCustom,
              },
            },
          },
          {
            name: T.settingsCustomFolder,
            desc: T.settingsCustomFolderDesc,
            visible: () => this.plugin.settings.attachmentLocation === "custom",
            control: { type: "folder", key: "customAttachmentPath", defaultValue: "attachments" },
          },
          toggle("interceptPaste", T.settingsInterceptPaste, T.settingsInterceptPasteDesc),
          toggle("interceptDrop", T.settingsInterceptDrop, T.settingsInterceptDropDesc),
          toggle("interceptImages", T.settingsInterceptImages, T.settingsInterceptImagesDesc),
        ],
      },

      {
        type: "group",
        heading: T.settingsFormats,
        items: [
          toggle("enableDocx", T.settingsEnableDocx, T.settingsFormatDesc),
          toggle("enableSheet", T.settingsEnableSheet, T.settingsFormatDesc),
          toggle("enablePptx", T.settingsEnablePptx, T.settingsFormatDesc),
          toggle("enableIwork", T.settingsEnableIwork, `${T.settingsIworkDesc} ${T.settingsFormatDesc}`),
          toggle("enableHtml", T.settingsEnableHtml, `${T.settingsHtmlDesc} ${T.settingsFormatDesc}`),
          toggle("enableText", T.settingsEnableText, `${T.settingsTextDesc} ${T.settingsFormatDesc}`),
          toggle("enableFallbackCard", T.settingsFallbackCard, T.settingsFallbackCardDesc),
        ],
      },

      {
        type: "group",
        heading: T.settingsAppearance,
        items: [
          {
            name: T.settingsMaxHeight,
            desc: T.settingsMaxHeightDesc,
            control: { type: "number", key: "embedMaxHeight", defaultValue: 420, min: 100, max: 10000, step: 1 },
          },
          toggle("showEmbedHeader", T.settingsShowHeader, T.settingsShowHeaderDesc),
          toggle("htmlAllowScripts", T.settingsAllowScripts, T.settingsAllowScriptsDesc),
          toggle("tableStripe", T.settingsTableStripe, T.settingsTableStripeDesc),
          {
            // text-only row (no control) pointing at the Style Settings panel
            name: T.settingsStyleSettingsHint,
            desc: T.settingsStyleSettingsHintDesc,
            render: (setting) => {
              setting.setName(T.settingsStyleSettingsHint).setDesc(T.settingsStyleSettingsHintDesc);
            },
          },
        ],
      },
    ];
  }

  /** Declarative controls read from `this.plugin.settings`. */
  getControlValue(key: string): unknown {
    const store = this.plugin.settings as unknown as Record<string, unknown>;
    return store[key];
  }

  /** Declarative controls persist through `plugin.saveSettings()`. */
  setControlValue(key: string, value: unknown): void {
    const store = this.plugin.settings as unknown as Record<string, unknown>;
    if (key === "customAttachmentPath" && typeof value === "string") {
      store[key] = normalizePath(value.trim() || "attachments");
    } else {
      store[key] = value;
    }
    void this.plugin.saveSettings();
    void this.plugin.saveSettings();
    // v0.8 实测反馈 #1: format toggles re-sync the extension registry
    // immediately — no manual restart. Open tabs keep their view; new file
    // opens follow the new setting.
    if (FORMAT_REGISTRATION_KEYS.has(key)) {
      this.plugin.applyFormatToggles();
    }
    if (key === "language") {
      // Every label/desc/heading is computed from t(settings) inside
      // getSettingDefinitions(); Obsidian caches settingItems at addSettingTab
      // time and only calls refreshDomState() after a control change, so the
      // tab stayed in the old language until an Obsidian restart. update()
      // re-runs getSettingDefinitions(), refreshes the search index and
      // re-renders the open tab in the new language right away (no-op when
      // the tab is not currently displayed). Deferred one tick so the
      // framework finishes its own post-change bookkeeping first.
      window.setTimeout(() => {
        // The declarative re-render skips the row that holds keyboard focus;
        // the language dropdown keeps focus after a change, so blur it first
        // or its own label would stay in the old language.
        const active = document.activeElement;
        if (active instanceof HTMLElement && this.containerEl.contains(active)) {
          active.blur();
        }
        this.update();
        // Open tab views and inline embeds bake translated strings at render
        // time — re-render them so the switch is instant everywhere.
        this.plugin.refreshLocalizedUi();
      }, 0);
    }
  }
}

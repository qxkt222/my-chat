// components/plugins/PluginWizardSection.tsx — Plugins 面板「新建」Tab（契约 §6.4）
//
// 表单填写 → 实时预览（manifest JSON + 空白行 + 生成入口 ESM）→ 生成并安装：
//   getAppDir → createDir(<app_data>/plugins/<id>) → writeFile(manifest.json / index.js)
//   → usePluginRuntimeStore.rescanUserPlugins() → toast（到「管理」开启）。
// 仅调用既有 fs IPC 与前端模板（src/plugins/wizard-template.ts），不新增 Rust 命令。

import { useState } from "react";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { showToast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n";
import { logDiag } from "@/lib/ipc/diag";
import { createDir, deleteItem, getAppDir, listDir, writeFile } from "@/lib/ipc/fs";
import { PLUGIN_PERMISSIONS, PERMISSION_LABEL_KEY } from "@/plugins/permissions";
import { getPlugin, listPanelPlugins } from "@/plugins/registry";
import {
  buildWizardEntry,
  buildWizardManifest,
  sanitizeWizardId,
  validateWizardInput,
  type WizardInput,
} from "@/plugins/wizard-template";
import { useRegistryVersion } from "@/router/routes";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

const TOP_OPTIONS: { value: WizardInput["top"]; labelKey: string }[] = [
  { value: "work", labelKey: "category.work" },
  { value: "entertain", labelKey: "category.entertain" },
];

const SCOPE_OPTIONS: { value: WizardInput["scopeLevel"]; labelKey: string }[] = [
  { value: "global", labelKey: "plugins.wizard.scope.global" },
  { value: "top", labelKey: "plugins.wizard.scope.top" },
  { value: "panel", labelKey: "plugins.wizard.scope.panel" },
];

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 输入 id 时即时归一（保留尾部连字符，避免无法键入 `my-plugin`）。 */
function normalizeIdInput(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64);
}

export function PluginWizardSection() {
  const t = useT();
  useRegistryVersion();

  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<WizardInput["category"]>("work");
  const [scopeLevel, setScopeLevel] = useState<WizardInput["scopeLevel"]>("top");
  const [top, setTop] = useState<WizardInput["top"]>("work");
  const [panel, setPanel] = useState("");
  const [withPanel, setWithPanel] = useState(true);
  const [withSettingsPage, setWithSettingsPage] = useState(false);
  const [withCommand, setWithCommand] = useState(false);
  const [withTool, setWithTool] = useState(false);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  const input: WizardInput = {
    id,
    name,
    description,
    category,
    scopeLevel,
    top,
    panel,
    withPanel,
    withSettingsPage,
    withCommand,
    withTool,
    permissions,
  };

  const manifest = buildWizardManifest(input);
  const entry = buildWizardEntry(input);
  const preview = `${JSON.stringify(manifest, null, 2)}\n\n${entry}`;

  const panelOptions = listPanelPlugins()
    .map((plugin) => {
      const panelDef = plugin.manifest.panel;
      return {
        value: panelDef?.id ?? plugin.manifest.id,
        label: panelDef?.labelKey ? t(panelDef.labelKey) : plugin.manifest.name,
      };
    })
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));

  const togglePermission = (perm: string, checked: boolean) => {
    setPermissions((prev) =>
      checked ? (prev.includes(perm) ? prev : [...prev, perm]) : prev.filter((p) => p !== perm)
    );
  };

  const handleCreate = async () => {
    const errors = validateWizardInput(input);
    if (errors.length > 0) {
      showToast("error", t(errors[0] ?? "plugins.wizard.idInvalid"));
      return;
    }
    const cleanId = sanitizeWizardId(id);
    if (getPlugin(cleanId)) {
      showToast("error", t("plugins.wizard.exists"));
      return;
    }
    setCreating(true);
    try {
      const appDir = (await getAppDir()).replace(/[\\/]+$/, "");
      const pluginsDir = `${appDir}/plugins`;
      const dir = `${pluginsDir}/${cleanId}`;
      // 磁盘上已有同名目录（例如损坏的旧插件未注册进 registry）也拒绝覆盖。
      let existing: string[] = [];
      try {
        const listed = await listDir(pluginsDir);
        if (Array.isArray(listed)) existing = listed;
      } catch {
        // 插件目录不存在/不可列：视为无同名目录
      }
      const cleanIdLower = cleanId.toLowerCase();
      if (existing.some((n) => n.toLowerCase() === cleanIdLower)) {
        showToast("error", t("plugins.wizard.exists"));
        return;
      }
      await createDir(dir);
      await writeFile(`${dir}/manifest.json`, JSON.stringify(manifest, null, 2));
      await writeFile(`${dir}/index.js`, entry);
      const res = await usePluginRuntimeStore.getState().rescanUserPlugins();
      // rescan 返回整目录扫描错误：只把本次插件自己的错误当作创建失败，
      // 其它坏插件的错误不应误删刚建好的目录。
      const own = res.errors.filter((e) => e.startsWith(`${cleanId}: `));
      const other = res.errors.filter((e) => !e.startsWith(`${cleanId}: `));
      if (other.length > 0) logDiag(`wizard rescan ignored errors: ${other.join(" | ")}`);
      if (own.length > 0) {
        // 本次插件扫描报错（如 manifest 非法）：清理刚写入的目录，避免留下损坏插件。
        try {
          await deleteItem(dir);
        } catch {
          // 清理失败忽略
        }
        const raw = own[0] ?? "";
        const hint = raw.includes("正常模式") ? `（${t("plugins.modeHint")}）` : "";
        showToast("error", t("plugins.wizard.createFailed", { error: `${raw}${hint}` }));
        return;
      }
      showToast("success", t("plugins.wizard.created", { name: manifest.name }));
    } catch (err) {
      const msg = errorMessage(err);
      const hint = msg.includes("正常模式") ? `（${t("plugins.modeHint")}）` : "";
      showToast("error", t("plugins.wizard.createFailed", { error: `${msg}${hint}` }));
    } finally {
      setCreating(false);
    }
  };

  return (
    <section data-testid="plugin-wizard-section" className="flex flex-col gap-sp-4">
      <h3 className="text-fs-14 font-semibold text-ink">{t("plugins.wizard.title")}</h3>

      <div className="grid grid-cols-1 gap-sp-3 md:grid-cols-2">
        <div className="flex flex-col gap-sp-1">
          <label htmlFor="wizard-id" className="text-fs-12 text-ink-dim">
            {t("plugins.wizard.id")}
          </label>
          <Input
            id="wizard-id"
            data-testid="wizard-id"
            value={id}
            placeholder="my-plugin"
            onChange={(e) => setId(normalizeIdInput(e.target.value))}
          />
        </div>

        <div className="flex flex-col gap-sp-1">
          <label htmlFor="wizard-name" className="text-fs-12 text-ink-dim">
            {t("plugins.wizard.name")}
          </label>
          <Input
            id="wizard-name"
            data-testid="wizard-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-sp-1 md:col-span-2">
          <label htmlFor="wizard-description" className="text-fs-12 text-ink-dim">
            {t("plugins.wizard.description")}
          </label>
          <Input
            id="wizard-description"
            data-testid="wizard-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-sp-1">
          <label htmlFor="wizard-category" className="text-fs-12 text-ink-dim">
            {t("plugins.wizard.category")}
          </label>
          <Select
            id="wizard-category"
            data-testid="wizard-category"
            value={category}
            onChange={(v) => setCategory(v === "entertain" ? "entertain" : "work")}
            options={TOP_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          />
        </div>

        <div className="flex flex-col gap-sp-1">
          <label htmlFor="wizard-scope" className="text-fs-12 text-ink-dim">
            {t("plugins.wizard.scope")}
          </label>
          <Select
            id="wizard-scope"
            data-testid="wizard-scope"
            value={scopeLevel}
            onChange={(v) => setScopeLevel(v === "global" || v === "panel" ? v : "top")}
            options={SCOPE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          />
        </div>

        {scopeLevel !== "global" && (
          <div className="flex flex-col gap-sp-1">
            <label htmlFor="wizard-top" className="text-fs-12 text-ink-dim">
              {t("plugins.wizard.top")}
            </label>
            <Select
              id="wizard-top"
              data-testid="wizard-top"
              value={top}
              onChange={(v) => setTop(v === "entertain" ? "entertain" : "work")}
              options={TOP_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
            />
          </div>
        )}

        {scopeLevel === "panel" && (
          <div className="flex flex-col gap-sp-1">
            <label htmlFor="wizard-panel" className="text-fs-12 text-ink-dim">
              {t("plugins.wizard.panel")}
            </label>
            <Select
              id="wizard-panel"
              data-testid="wizard-panel"
              value={panel}
              onChange={setPanel}
              options={[{ value: "", label: "—" }, ...panelOptions]}
            />
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-sp-3">
        <div data-testid="wizard-with-panel">
          <Checkbox
            checked={withPanel}
            onChange={setWithPanel}
            label={t("plugins.wizard.withPanel")}
          />
        </div>
        <div data-testid="wizard-with-settings-page">
          <Checkbox
            checked={withSettingsPage}
            onChange={setWithSettingsPage}
            label={t("plugins.wizard.withSettingsPage")}
          />
        </div>
        <div data-testid="wizard-with-command">
          <Checkbox
            checked={withCommand}
            onChange={setWithCommand}
            label={t("plugins.wizard.withCommand")}
          />
        </div>
        <div data-testid="wizard-with-tool">
          <Checkbox
            checked={withTool}
            onChange={setWithTool}
            label={t("plugins.wizard.withTool")}
          />
        </div>
      </div>

      <div className="flex flex-col gap-sp-2">
        <span className="text-fs-12 text-ink-dim">{t("plugins.wizard.permissions")}</span>
        <div className="flex flex-wrap items-center gap-sp-3">
          {PLUGIN_PERMISSIONS.map((perm) => (
            <div key={perm} data-testid={`wizard-perm-${perm}`}>
              <Checkbox
                checked={permissions.includes(perm)}
                onChange={(checked) => togglePermission(perm, checked)}
                label={t(PERMISSION_LABEL_KEY[perm])}
              />
            </div>
          ))}
        </div>
        <p data-testid="wizard-perm-hint" className="text-fs-11 leading-lh-body text-ink-mute">
          {t("plugins.permissionCaveat")}
        </p>
      </div>

      <div className="flex flex-col gap-sp-2">
        <span className="text-fs-12 text-ink-dim">{t("plugins.wizard.preview")}</span>
        <pre
          data-testid="wizard-preview"
          className="max-h-[280px] overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius-sm)] border border-line bg-surface-2 p-sp-3 font-mono text-fs-11 text-ink-dim"
        >
          {preview}
        </pre>
      </div>

      <div className="flex items-center justify-end gap-sp-2">
        <Button
          size="sm"
          variant="accent"
          data-testid="wizard-create"
          loading={creating}
          icon={<Wand2 className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => {
            void handleCreate();
          }}
        >
          {t("plugins.wizard.create")}
        </Button>
      </div>
    </section>
  );
}

export default PluginWizardSection;

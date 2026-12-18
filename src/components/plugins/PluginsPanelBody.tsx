// components/plugins/PluginsPanelBody.tsx — 插件面板内容（工具 → 插件）
//
// 只做「看见」和「操作」：列表、安装（本地/URL）、启停、卸载、能力明细。
// 宿主（src/components/panels/PluginsPanel.tsx，由壳代理创建）负责 Panel 外框；
// 设置弹窗里的 PluginManager 也复用这一份内容，避免两套实现漂移。

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import clsx from "clsx";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FileJson,
  Globe,
  Link2,
  Play,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Upload,
} from "lucide-react";
import type { Tone } from "@/components/ui/Badge";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { SearchInput } from "@/components/ui/SearchInput";
import { Switch } from "@/components/ui/Switch";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { showToast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n";
import { useAppConfigStore } from "@/stores/useAppConfigStore";
import { usePluginStore } from "@/stores/usePluginStore";
import type { ChatPlugin } from "@/plugin/types";
import type { DeclarativeHttp, PluginCapability } from "@/plugin/schema";
import { executeHttp, grantHttp, isHttpGranted, revokeHttp } from "@/plugin/http";
import { AppPluginsSection } from "@/components/plugins/AppPluginsSection";
import { PluginDebugSection } from "@/components/plugins/PluginDebugSection";
import { PluginWizardSection } from "@/components/plugins/PluginWizardSection";
import { Tabs } from "@/components/ui/Tabs";

type PluginsTab = "manage" | "debug" | "wizard";

const COPY = {
  installLocal: { zh: "安装本地文件", en: "Install file" },
  installUrl: { zh: "从 URL 安装", en: "Install from URL" },
  refresh: { zh: "刷新", en: "Refresh" },
  search: { zh: "搜索插件…", en: "Search plugins…" },
  searchAria: { zh: "搜索插件", en: "Search plugins" },
  emptyTitle: { zh: "暂无插件", en: "No plugins" },
  emptyDesc: {
    zh: "安装声明式 JSON 插件后，可在这里启停、查看能力与卸载。",
    en: "Install a declarative JSON plugin to manage it here.",
  },
  localNotice: {
    zh: "后端 plugin_* 命令未就绪，当前使用 localStorage 兜底保存。",
    en: "Backend plugin_* commands are unavailable; records are kept in localStorage.",
  },
  builtin: { zh: "内置", en: "Built-in" },
  installed: { zh: "已安装", en: "Installed" },
  active: { zh: "已启用", en: "Active" },
  inactive: { zh: "已停用", en: "Disabled" },
  delete: { zh: "卸载", en: "Uninstall" },
  copy: { zh: "复制", en: "Copy" },
  details: { zh: "详情", en: "Details" },
  hideDetails: { zh: "收起", en: "Hide" },
  commands: { zh: "命令", en: "Commands" },
  prompts: { zh: "提示词", en: "Prompts" },
  httpCap: { zh: "网络请求", en: "HTTP" },
  transforms: { zh: "变换", en: "Transforms" },
  grant: { zh: "授权", en: "Allow" },
  revoke: { zh: "撤销授权", en: "Revoke" },
  test: { zh: "测试", en: "Test" },
  authorized: { zh: "已授权", en: "Allowed" },
  urlTitle: { zh: "从 URL 安装插件", en: "Install plugin from URL" },
  urlLabel: { zh: "插件 JSON 地址（仅 https）", en: "Plugin JSON URL (https only)" },
  urlPlaceholder: { zh: "https://example.com/plugin.json", en: "https://example.com/plugin.json" },
  install: { zh: "安装", en: "Install" },
  cancel: { zh: "取消", en: "Cancel" },
  installedOk: { zh: "已安装：{name}", en: "Installed: {name}" },
  updatedOk: { zh: "已更新：{name}", en: "Updated: {name}" },
  installFailed: { zh: "安装失败", en: "Install failed" },
  removedOk: { zh: "已卸载：{name}", en: "Uninstalled: {name}" },
  copyOk: {
    zh: "模板已复制，粘贴到输入框即可使用",
    en: "Template copied; paste it into the input box",
  },
  copyFailed: { zh: "复制失败", en: "Copy failed" },
  deleteConfirm: {
    zh: "确定卸载「{name}」？该操作不可撤销。",
    en: 'Uninstall "{name}"? This cannot be undone.',
  },
  fileTooLarge: { zh: "插件文件超过 256KB 上限", en: "Plugin file exceeds the 256KB limit" },
  readFailed: { zh: "读取文件失败", en: "Failed to read the file" },
  httpConfirm: {
    zh: "插件「{name}」请求发起网络访问：\n\n{method} {url}\n\n仅允许 https。是否允许？",
    en: 'Plugin "{name}" requests network access:\n\n{method} {url}\n\nOnly https is allowed. Allow?',
  },
  httpResult: { zh: "HTTP {status}", en: "HTTP {status}" },
  capCommand: { zh: "命令", en: "Command" },
  capPrompt: { zh: "提示词", en: "Prompt" },
  capHttp: { zh: "网络", en: "HTTP" },
  capTransform: { zh: "变换", en: "Transform" },
} as const;

type CopyKey = keyof typeof COPY;

function useLocalText() {
  const locale = useAppConfigStore((s) => s.locale);
  return useCallback(
    (key: CopyKey, vars?: Record<string, string | number>) => {
      const entry = COPY[key];
      const template = entry[locale] || entry.en;
      if (!vars) return template;
      return Object.entries(vars).reduce(
        (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
        template as string
      );
    },
    [locale]
  );
}

const CAP_TONE: Record<PluginCapability, Tone> = {
  command: "blue",
  prompt: "success",
  http: "warning",
  transform: "neutral",
};

const CAP_LABEL_KEY: Record<PluginCapability, CopyKey> = {
  command: "capCommand",
  prompt: "capPrompt",
  http: "capHttp",
  transform: "capTransform",
};

function PluginCapabilityBadges({
  plugin,
  label,
}: {
  plugin: ChatPlugin;
  label: (key: CopyKey) => string;
}) {
  const capabilities = plugin.capabilities ?? [];
  if (capabilities.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-sp-1">
      {capabilities.map((cap) => (
        <Badge key={cap} tone={CAP_TONE[cap]}>
          {label(CAP_LABEL_KEY[cap])}
        </Badge>
      ))}
    </div>
  );
}

function HttpCapabilityRow({
  plugin,
  spec,
  granted,
  onGrantChange,
  label,
}: {
  plugin: ChatPlugin;
  spec: DeclarativeHttp;
  granted: boolean;
  onGrantChange: () => void;
  label: (key: CopyKey, vars?: Record<string, string | number>) => string;
}) {
  const [testing, setTesting] = useState(false);

  const runTest = async () => {
    setTesting(true);
    try {
      const result = await executeHttp({
        pluginId: plugin.manifest.id,
        spec,
        authorize: async (request) =>
          askConfirm(
            label("httpConfirm", {
              name: plugin.manifest.name,
              method: request.method,
              url: request.url,
            })
          ),
      });
      onGrantChange();
      showToast(
        "success",
        `${label("httpResult", { status: result.status })} · ${result.body.slice(0, 120)}`
      );
    } catch (e) {
      onGrantChange();
      showToast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-sp-2 rounded-[var(--radius-sm)] border border-line bg-surface-2 px-sp-2 py-sp-1">
      <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-mute" />
      <span className="font-mono text-fs-11 text-ink-dim">{spec.method}</span>
      <span
        className="min-w-0 flex-1 truncate font-mono text-fs-11 text-ink-mute"
        title={spec.urlTemplate}
      >
        {spec.urlTemplate}
      </span>
      <Button
        size="sm"
        variant={granted ? "ghost" : "accent"}
        icon={
          granted ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldOff className="h-3.5 w-3.5" />
        }
        onClick={() => {
          if (granted) revokeHttp(plugin.manifest.id, spec.id);
          else grantHttp(plugin.manifest.id, spec.id);
          onGrantChange();
        }}
      >
        {granted ? label("revoke") : label("grant")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon={<Play className="h-3.5 w-3.5" />}
        loading={testing}
        onClick={() => void runTest()}
      >
        {label("test")}
      </Button>
    </div>
  );
}

function PluginDetails({
  plugin,
  label,
}: {
  plugin: ChatPlugin;
  label: (key: CopyKey, vars?: Record<string, string | number>) => string;
}) {
  const [, setGrantVersion] = useState(0);
  const manifest = plugin.declarative;

  const copyPrompt = async (template: string) => {
    try {
      await navigator.clipboard.writeText(template);
      showToast("success", label("copyOk"));
    } catch {
      showToast("error", label("copyFailed"));
    }
  };

  if (!manifest) return null;

  // localStorage 读取很便宜；授权变更后由 setGrantVersion 触发重渲染即可。
  const grants = new Map<string, boolean>();
  for (const spec of manifest.http) {
    grants.set(spec.id, isHttpGranted(plugin.manifest.id, spec.id));
  }

  return (
    <div className="mt-sp-3 flex flex-col gap-sp-3 border-t border-line pt-sp-3">
      {manifest.commands.length > 0 && (
        <div>
          <p className="mb-sp-1 text-fs-11 font-semibold text-ink-dim">{label("commands")}</p>
          <div className="flex flex-col gap-sp-1">
            {manifest.commands.map((command) => (
              <div key={command.name} className="text-fs-11 text-ink-mute">
                <span className="font-mono text-ink-dim">/{command.name}</span>
                {command.description ? ` — ${command.description}` : ""}
              </div>
            ))}
          </div>
        </div>
      )}

      {manifest.prompts.length > 0 && (
        <div>
          <p className="mb-sp-1 text-fs-11 font-semibold text-ink-dim">{label("prompts")}</p>
          <div className="flex flex-col gap-sp-1">
            {manifest.prompts.map((prompt) => (
              <div key={prompt.id} className="flex items-center gap-sp-2">
                <span
                  className="min-w-0 flex-1 truncate text-fs-11 text-ink-mute"
                  title={prompt.template}
                >
                  {prompt.label}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Copy className="h-3.5 w-3.5" />}
                  onClick={() => void copyPrompt(prompt.template)}
                >
                  {label("copy")}
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {manifest.http.length > 0 && (
        <div>
          <p className="mb-sp-1 text-fs-11 font-semibold text-ink-dim">{label("httpCap")}</p>
          <div className="flex flex-col gap-sp-1">
            {manifest.http.map((spec) => (
              <HttpCapabilityRow
                key={spec.id}
                plugin={plugin}
                spec={spec}
                granted={grants.get(spec.id) ?? false}
                onGrantChange={() => setGrantVersion((v) => v + 1)}
                label={label}
              />
            ))}
          </div>
        </div>
      )}

      {manifest.transforms.length > 0 && (
        <div>
          <p className="mb-sp-1 text-fs-11 font-semibold text-ink-dim">{label("transforms")}</p>
          <div className="flex flex-col gap-sp-1">
            {manifest.transforms.map((transform) => (
              <div
                key={transform.id}
                className="truncate font-mono text-fs-11 text-ink-mute"
                title={transform.pattern}
              >
                {transform.id}: /{transform.pattern}/ → {transform.replacement}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function PluginRow({ plugin }: { plugin: ChatPlugin }) {
  const label = useLocalText();
  const t = useT();
  const toggle = usePluginStore((s) => s.toggle);
  const remove = usePluginStore((s) => s.remove);
  const [expanded, setExpanded] = useState(false);

  const isBuiltin = !plugin.declarative;
  const hasDetails = plugin.declarative !== undefined;

  const handleRemove = async () => {
    const confirmed = await askConfirm(label("deleteConfirm", { name: plugin.manifest.name }));
    if (!confirmed) return;
    await remove(plugin.manifest.id);
    showToast("success", label("removedOk", { name: plugin.manifest.name }));
  };

  return (
    <div
      data-testid="plugin-row"
      data-plugin-id={plugin.manifest.id}
      className={clsx(
        "rounded-[var(--radius-md)] border p-sp-3",
        plugin.enabled ? "border-blue-200 bg-blue-50/40" : "border-line bg-surface"
      )}
    >
      <div className="flex items-start gap-sp-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-sp-2">
            <span className="text-fs-13 font-semibold text-ink">{plugin.manifest.name}</span>
            <span className="text-fs-11 text-ink-mute">v{plugin.manifest.version}</span>
            <Badge tone={isBuiltin ? "neutral" : "blue"}>
              {isBuiltin ? label("builtin") : label("installed")}
            </Badge>
            <Badge tone={plugin.enabled ? "success" : "neutral"}>
              {plugin.enabled ? label("active") : label("inactive")}
            </Badge>
          </div>
          <p
            className="mt-sp-1 truncate text-fs-12 text-ink-mute"
            title={plugin.manifest.description}
          >
            {plugin.manifest.description || plugin.manifest.id}
          </p>
          <div className="mt-sp-2 flex flex-wrap items-center gap-sp-2">
            <span className="text-fs-11 text-ink-mute">{plugin.manifest.author || "—"}</span>
            <PluginCapabilityBadges plugin={plugin} label={label} />
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-sp-1">
          {hasDetails && (
            <IconButton
              icon={
                expanded ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )
              }
              label={expanded ? label("hideDetails") : label("details")}
              onClick={() => setExpanded((v) => !v)}
            />
          )}
          <Switch
            checked={plugin.enabled}
            onChange={() => toggle(plugin.manifest.id)}
            ariaLabel={plugin.enabled ? t("plugins.active") : label("inactive")}
            size="sm"
          />
          {!isBuiltin && (
            <IconButton
              icon={<Trash2 className="h-4 w-4" />}
              label={label("delete")}
              onClick={() => void handleRemove()}
            />
          )}
        </div>
      </div>

      {expanded && hasDetails && <PluginDetails plugin={plugin} label={label} />}
    </div>
  );
}

export interface PluginsPanelBodyProps {
  className?: string;
}

export function PluginsPanelBody({ className }: PluginsPanelBodyProps) {
  const label = useLocalText();
  const t = useT();
  const plugins = usePluginStore((s) => s.plugins);
  const storage = usePluginStore((s) => s.storage);
  const loading = usePluginStore((s) => s.loading);
  const lastError = usePluginStore((s) => s.lastError);
  const load = usePluginStore((s) => s.load);
  const refresh = usePluginStore((s) => s.refresh);
  const installJson = usePluginStore((s) => s.installJson);
  const installUrl = usePluginStore((s) => s.installUrl);

  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<PluginsTab>("manage");
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlValue, setUrlValue] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return plugins;
    return plugins.filter((plugin) => {
      const haystack = [
        plugin.manifest.name,
        plugin.manifest.id,
        plugin.manifest.description,
        plugin.manifest.author,
      ]
        .join("\n")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [plugins, query]);

  const pickFile = () => fileRef.current?.click();

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 256 * 1024) {
      showToast("error", label("fileTooLarge"));
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      showToast("error", label("readFailed"));
      return;
    }
    const result = await installJson(text);
    if (!result.ok) {
      showToast("error", `${label("installFailed")}：${result.errors.join("；")}`);
      return;
    }
    showToast(
      "success",
      label(result.replaced ? "updatedOk" : "installedOk", {
        name: result.id ?? "",
      })
    );
  };

  const handleUrlInstall = async () => {
    setInstalling(true);
    setUrlError(null);
    const result = await installUrl(urlValue);
    setInstalling(false);
    if (!result.ok) {
      setUrlError(result.errors.join("\n"));
      return;
    }
    setUrlOpen(false);
    setUrlValue("");
    showToast(
      "success",
      label(result.replaced ? "updatedOk" : "installedOk", {
        name: result.id ?? "",
      })
    );
  };

  return (
    <div className={clsx("flex flex-col gap-sp-4", className)}>
      <Tabs
        items={[
          { value: "manage", label: t("plugins.tab.manage") },
          { value: "debug", label: t("plugins.tab.debug") },
          { value: "wizard", label: t("plugins.tab.wizard") },
        ]}
        value={tab}
        onChange={(value) => {
          setTab(value === "debug" || value === "wizard" ? value : "manage");
        }}
        ariaLabel={t("plugins.title")}
      />

      {tab === "debug" && <PluginDebugSection />}
      {tab === "wizard" && <PluginWizardSection />}

      {tab === "manage" && (
        <>
          <AppPluginsSection />

          <div className="flex flex-wrap items-center gap-sp-2">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={label("search")}
              ariaLabel={label("searchAria")}
              className="min-w-[180px] flex-1"
            />
            <Button
              size="sm"
              variant="ghost"
              icon={<Upload className="h-3.5 w-3.5" />}
              onClick={pickFile}
            >
              {label("installLocal")}
            </Button>
            <Button
              size="sm"
              variant="accent"
              icon={<Link2 className="h-3.5 w-3.5" />}
              onClick={() => {
                setUrlError(null);
                setUrlOpen(true);
              }}
            >
              {label("installUrl")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              loading={loading}
              onClick={() => void refresh()}
            >
              {label("refresh")}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void handleFile(e)}
            />
          </div>

          {storage === "local" && (
            <div
              data-testid="plugin-local-notice"
              className="flex items-start gap-sp-2 rounded-[var(--radius-sm)] border border-warning bg-warning-bg px-sp-3 py-sp-2 text-fs-11 text-warning"
            >
              <FileJson aria-hidden="true" className="mt-[1px] h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0">
                {label("localNotice")}
                {lastError ? (
                  <span className="ml-sp-1 break-all opacity-70">({lastError})</span>
                ) : null}
              </span>
            </div>
          )}

          {filtered.length === 0 ? (
            <EmptyState
              icon={<Puzzle className="h-8 w-8" />}
              title={label("emptyTitle")}
              description={label("emptyDesc")}
              action={
                <Button
                  size="sm"
                  variant="accent"
                  icon={<Upload className="h-3.5 w-3.5" />}
                  onClick={pickFile}
                >
                  {label("installLocal")}
                </Button>
              }
            />
          ) : (
            <div className="flex flex-col gap-sp-2">
              {filtered.map((plugin) => (
                <PluginRow key={plugin.manifest.id} plugin={plugin} />
              ))}
            </div>
          )}

          <div className="flex items-center gap-sp-2 text-fs-11 text-ink-mute">
            <Puzzle aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{t("plugins.title")}</span>
            <span>· {plugins.length}</span>
          </div>

          <Dialog
            open={urlOpen}
            onClose={() => setUrlOpen(false)}
            title={label("urlTitle")}
            width={520}
            footer={
              <>
                <Button size="sm" variant="ghost" onClick={() => setUrlOpen(false)}>
                  {label("cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={installing}
                  disabled={urlValue.trim().length === 0}
                  onClick={() => void handleUrlInstall()}
                >
                  {label("install")}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-sp-3">
              <Input
                value={urlValue}
                onChange={(e) => {
                  setUrlValue(e.target.value);
                  setUrlError(null);
                }}
                placeholder={label("urlPlaceholder")}
                aria-label={label("urlLabel")}
                invalid={urlError !== null}
                hint={label("urlLabel")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && urlValue.trim()) void handleUrlInstall();
                }}
              />
              {urlError && (
                <pre className="max-h-[120px] overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius-sm)] border border-danger bg-danger-bg p-sp-2 text-fs-11 text-danger">
                  {urlError}
                </pre>
              )}
            </div>
          </Dialog>
        </>
      )}
    </div>
  );
}

export default PluginsPanelBody;

// panels/SearchPanel.tsx — 搜索聚合面板（契约 docs/search-aggregation-contract.md §3.2）
//
// 两个 tab：
//   · search：内嵌聚合（17 家服务商）/ 跳转式（通用 5 + 站内 6 + 自定义引擎）
//     搜索、结果列表、失败兜底、AI 摘要、搜索历史（最多展示 20 条）；
//   · settings：当前服务商与 key / SearXNG 实例 / 最大结果数 / AI 摘要开关 /
//     默认跳转引擎 / 自定义引擎增删改（本地草稿，点「保存」才 saveConfig）。
//
// 状态与副作用都在 useSearchStore，这里只做渲染与表单校验。

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Globe, Search as SearchIcon, Trash2, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { SEARCH_PROVIDERS, getSearchProvider } from "@/lib/websearch/providers";
import {
  CUSTOM_ENGINES_MAX,
  CUSTOM_ENGINE_NAME_MAX,
  JUMP_ENGINES,
  buildJumpUrl,
  openExternalUrl,
  parseCustomEngines,
  resolveJumpTemplate,
  type CustomEngine,
} from "@/lib/websearch/engines";
import {
  SEARCH_DEFAULT_ENGINE,
  SEARCH_MAX_RESULTS_MAX,
  SEARCH_MAX_RESULTS_MIN,
  isValidMaxResults,
  useSearchStore,
  type SearchConfig,
} from "@/stores/useSearchStore";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
import { SearchInput } from "@/components/ui/SearchInput";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingState } from "@/components/ui/LoadingState";
import { ListRow } from "@/components/ui/ListRow";
import { IconButton } from "@/components/ui/IconButton";
import { showToast } from "@/components/ui/Toast";

/** 历史区最多展示的条数（存储上限仍是 50）。 */
const HISTORY_VISIBLE = 20;

/** 服务商 id → i18n key（字面量供 scripts/audit.mjs 识别引用）。 */
const PROVIDER_LABEL_KEYS: Record<string, string> = {
  zhipu: "search.provider.zhipu",
  yuanbao: "search.provider.yuanbao",
  stepfun: "search.provider.stepfun",
  deepseek: "search.provider.deepseek",
  bocha: "search.provider.bocha",
  tavily: "search.provider.tavily",
  exa: "search.provider.exa",
  jina: "search.provider.jina",
  firecrawl: "search.provider.firecrawl",
  parallel: "search.provider.parallel",
  querit: "search.provider.querit",
  searchapi: "search.provider.searchapi",
  serply: "search.provider.serply",
  serpkite: "search.provider.serpkite",
  desearch: "search.provider.desearch",
  searxng: "search.provider.searxng",
  duckduckgo: "search.provider.duckduckgo",
};

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function providerLabel(id: string, t: Translate): string {
  const key = PROVIDER_LABEL_KEYS[id];
  return key !== undefined ? t(key) : id;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 结果 URL 的 host（解析失败退回原串）。 */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function jumpEngineOptions(
  customEngines: readonly CustomEngine[],
  t: Translate
): { value: string; label: string }[] {
  return [
    ...JUMP_ENGINES.map((e) => ({
      value: e.id,
      label:
        e.group === "general"
          ? `${t("search.engine.group.general")} · ${e.name}`
          : `${t("search.engine.group.site")} · ${e.name}`,
    })),
    ...customEngines.map((e) => ({
      value: e.id,
      label: `${t("search.engine.group.custom")} · ${e.name}`,
    })),
  ];
}

export function SearchPanel() {
  const t = useT();
  const [tab, setTab] = useState<"search" | "settings">("search");
  const loaded = useSearchStore((s) => s.loaded);
  const load = useSearchStore((s) => s.load);

  useEffect(() => {
    if (!useSearchStore.getState().loaded) void load();
  }, [load]);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="search">
      <Panel
        title={t("search.title")}
        subtitle={t("search.subtitle")}
        actions={
          <Tabs
            items={[
              { value: "search", label: t("search.tab.search") },
              { value: "settings", label: t("search.tab.settings") },
            ]}
            value={tab}
            onChange={(v) => setTab(v === "settings" ? "settings" : "search")}
            ariaLabel={t("search.tabsLabel")}
          />
        }
      >
        {tab === "search" ? <SearchTab /> : <SettingsTab key={loaded ? "loaded" : "unloaded"} />}
      </Panel>
    </div>
  );
}

// ── 搜索页 ────────────────────────────────────────────────

function SearchTab() {
  const t = useT();
  const config = useSearchStore((s) => s.config);
  const query = useSearchStore((s) => s.query);
  const status = useSearchStore((s) => s.status);
  const results = useSearchStore((s) => s.results);
  const error = useSearchStore((s) => s.error);
  const history = useSearchStore((s) => s.history);
  const summary = useSearchStore((s) => s.summary);
  const setQuery = useSearchStore((s) => s.setQuery);
  const runSearch = useSearchStore((s) => s.runSearch);
  const runSummary = useSearchStore((s) => s.runSummary);
  const saveConfig = useSearchStore((s) => s.saveConfig);
  const clearResults = useSearchStore((s) => s.clearResults);
  const removeHistory = useSearchStore((s) => s.removeHistory);
  const clearHistory = useSearchStore((s) => s.clearHistory);

  const providerOptions = useMemo(
    () => SEARCH_PROVIDERS.map((p) => ({ value: p.id, label: providerLabel(p.id, t) })),
    [t]
  );
  const engineOptions = useMemo(
    () => jumpEngineOptions(config.customEngines, t),
    [config.customEngines, t]
  );

  const persist = (patch: Partial<SearchConfig>) => {
    void saveConfig(patch).catch(() => {
      showToast("error", t("search.error.saveFailed"));
    });
  };

  const submit = () => {
    void runSearch(query);
  };

  const fallbackEngines: { id: string; name: string; template: string }[] = [
    ...JUMP_ENGINES,
    ...config.customEngines,
  ];

  return (
    <div className="flex flex-col gap-sp-4" data-testid="search-tab">
      <div role="search" className="flex flex-wrap items-center gap-sp-2">
        <div
          className="min-w-[200px] flex-1"
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
              e.preventDefault();
              submit();
            }
          }}
        >
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder={t("search.placeholder")}
            ariaLabel={t("search.placeholder")}
            clearLabel={t("search.clearInput")}
          />
        </div>
        <div className="w-36">
          <Select
            aria-label={t("search.modeLabel")}
            options={[
              { value: "inline", label: t("search.mode.inline") },
              { value: "jump", label: t("search.mode.jump") },
            ]}
            value={config.mode}
            onChange={(v) => {
              const nextMode = v === "jump" ? "jump" : "inline";
              // 切换模式后旧结果/状态/摘要不再对应（P3-2）
              if (nextMode !== config.mode) clearResults();
              persist({ mode: nextMode });
            }}
          />
        </div>
        {config.mode === "inline" ? (
          <div className="w-44">
            <Select
              aria-label={t("search.providerLabel")}
              options={providerOptions}
              value={config.provider}
              onChange={(v) => {
                // 切换服务商后旧结果/状态/摘要不再对应（P3-2）
                if (v !== config.provider) clearResults();
                persist({ provider: v });
              }}
            />
          </div>
        ) : (
          <div className="w-44">
            <Select
              aria-label={t("search.engineLabel")}
              options={engineOptions}
              value={config.engine}
              onChange={(v) => persist({ engine: v })}
            />
          </div>
        )}
        <Button
          icon={<SearchIcon className="h-3.5 w-3.5" />}
          loading={status === "searching"}
          onClick={submit}
        >
          {t("search.searchButton")}
        </Button>
      </div>

      {status === "searching" && <LoadingState message={t("search.searching")} />}

      {status === "idle" && (
        <EmptyState
          icon={<SearchIcon className="h-6 w-6" />}
          title={t("search.empty.title")}
          description={t("search.empty.description")}
        />
      )}

      {(status === "fallback" || status === "error") && (
        <div className="flex flex-col gap-sp-3" data-testid="search-error-area">
          <ErrorState message={error || t("search.error.title")} />
          {status === "fallback" && (
            <div className="rounded-[var(--radius-md)] border border-line bg-surface p-sp-4">
              <p className="text-fs-13 font-medium text-ink">{t("search.fallback.title")}</p>
              <p className="mt-sp-1 text-fs-12 text-ink-mute">{t("search.fallback.hint")}</p>
              <div className="mt-sp-3 flex flex-wrap gap-sp-2">
                {fallbackEngines.map((engine) => (
                  <Button
                    key={engine.id}
                    variant="ghost"
                    size="sm"
                    data-testid={`search-jump-${engine.id}`}
                    onClick={() => {
                      const template = resolveJumpTemplate(engine.id, config.customEngines);
                      if (template !== null) {
                        void openExternalUrl(buildJumpUrl(template, query));
                      }
                    }}
                  >
                    {engine.name}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {status === "done" && (
        <section
          aria-label={t("search.resultsLabel")}
          data-testid="search-results"
          className="flex flex-col gap-sp-2"
        >
          <div className="flex items-center justify-between gap-sp-2">
            <span className="text-fs-13 font-medium text-ink">
              {providerLabel(config.provider, t)}
            </span>
            <span className="text-fs-12 text-ink-mute">
              {t("search.resultCount", { n: results.length })}
            </span>
          </div>
          {results.length === 0 ? (
            <EmptyState
              icon={<Globe className="h-6 w-6" />}
              title={t("search.noResults.title")}
              description={t("search.noResults.description")}
            />
          ) : (
            <ul className="flex flex-col gap-sp-2">
              {results.map((item, index) => {
                const host = hostOf(item.url);
                return (
                  <li
                    key={`${item.url}-${index}`}
                    data-testid="search-result-item"
                    className="rounded-[var(--radius-md)] border border-line bg-surface p-sp-3"
                  >
                    <div className="flex items-start justify-between gap-sp-3">
                      <button
                        type="button"
                        onClick={() => {
                          void openExternalUrl(item.url);
                        }}
                        className="min-w-0 flex-1 truncate text-left text-fs-13 font-medium text-blue-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                      >
                        {item.title || item.url}
                      </button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid="search-result-open"
                        onClick={() => {
                          void openExternalUrl(item.url);
                        }}
                      >
                        {t("search.openInHost", { host })}
                      </Button>
                    </div>
                    <div className="mt-sp-1 text-fs-11 text-ink-mute">{host}</div>
                    {item.snippet !== "" && (
                      <p className="mt-sp-1 text-fs-12 leading-lh-body text-ink-dim">
                        {item.snippet}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {config.aiSummary && (
        <section
          data-testid="search-summary"
          className="rounded-[var(--radius-md)] border border-line bg-surface p-sp-4"
        >
          <div className="flex items-center justify-between gap-sp-2">
            <h3 className="text-fs-13 font-semibold text-ink">{t("search.summary.title")}</h3>
            <Button
              variant="ghost"
              size="sm"
              disabled={summary.status === "loading"}
              onClick={() => {
                void runSummary();
              }}
            >
              {t("search.summary.regenerate")}
            </Button>
          </div>
          <div className="mt-sp-2">
            {summary.status === "loading" && <LoadingState message={t("search.summary.loading")} />}
            {summary.status === "done" && (
              <p
                data-testid="search-summary-text"
                className="whitespace-pre-wrap text-fs-13 leading-lh-body text-ink"
              >
                {summary.text}
              </p>
            )}
            {summary.status === "error" && (
              <p role="alert" data-testid="search-summary-error" className="text-fs-12 text-danger">
                {summary.error || t("search.error.summaryFailed")}
              </p>
            )}
          </div>
        </section>
      )}

      {history.length > 0 && (
        <section data-testid="search-history" className="flex flex-col gap-sp-2">
          <div className="flex items-center justify-between gap-sp-2">
            <h3 className="text-fs-13 font-semibold text-ink">{t("search.history.title")}</h3>
            <Button variant="ghost" size="sm" onClick={() => clearHistory()}>
              {t("search.history.clear")}
            </Button>
          </div>
          <div className="overflow-hidden rounded-[var(--radius-md)] border border-line bg-surface">
            {history.slice(0, HISTORY_VISIBLE).map((entry) => (
              <ListRow
                key={entry.q}
                title={entry.q}
                onClick={() => {
                  void runSearch(entry.q);
                }}
                actions={
                  <IconButton
                    size="sm"
                    icon={<X className="h-3.5 w-3.5" />}
                    label={t("search.history.remove", { q: entry.q })}
                    onClick={() => removeHistory(entry.q)}
                  />
                }
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ── 设置页 ────────────────────────────────────────────────

function SettingField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-sp-1">
      <span className="text-fs-12 font-medium text-ink-dim">{label}</span>
      {children}
    </div>
  );
}

function SettingsTab() {
  const t = useT();
  const config = useSearchStore((s) => s.config);
  const saveConfig = useSearchStore((s) => s.saveConfig);

  const [draft, setDraft] = useState<SearchConfig>(() => ({
    ...config,
    keys: { ...config.keys },
    customEngines: config.customEngines.map((e) => ({ ...e })),
  }));
  const [maxResultsText, setMaxResultsText] = useState(String(config.maxResults));
  const [newName, setNewName] = useState("");
  const [newTemplate, setNewTemplate] = useState("");
  const [customError, setCustomError] = useState("");
  const [maxResultsError, setMaxResultsError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);

  const providerInfo = getSearchProvider(draft.provider);
  const showKeyField = providerInfo?.needsKey === true || providerInfo?.keyOptional === true;
  const engineOptions = useMemo(
    () => jumpEngineOptions(draft.customEngines, t),
    [draft.customEngines, t]
  );

  const addCustomEngine = () => {
    const name = newName.trim();
    const template = newTemplate.trim();
    const validName = name !== "" && Array.from(name).length <= CUSTOM_ENGINE_NAME_MAX;
    const validTemplate =
      (template.startsWith("http://") || template.startsWith("https://")) &&
      template.includes("{query}");
    if (!validName || !validTemplate || draft.customEngines.length >= CUSTOM_ENGINES_MAX) {
      setCustomError(t("search.error.customEngineInvalid"));
      return;
    }
    const used = new Set(draft.customEngines.map((e) => e.id));
    let seq = draft.customEngines.length + 1;
    let id = `custom_${seq}`;
    while (used.has(id)) {
      seq += 1;
      id = `custom_${seq}`;
    }
    setDraft((d) => ({ ...d, customEngines: [...d.customEngines, { id, name, template }] }));
    setNewName("");
    setNewTemplate("");
    setCustomError("");
  };

  const updateCustomEngine = (id: string, patch: Partial<CustomEngine>) => {
    setDraft((d) => ({
      ...d,
      customEngines: d.customEngines.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    }));
    if (customError !== "") setCustomError("");
  };

  const removeCustomEngine = (id: string) => {
    setDraft((d) => ({
      ...d,
      customEngines: d.customEngines.filter((e) => e.id !== id),
      engine: d.engine === id ? SEARCH_DEFAULT_ENGINE : d.engine,
    }));
    if (customError !== "") setCustomError("");
  };

  const save = async () => {
    setSaveError("");
    setMaxResultsError("");
    const trimmedMax = maxResultsText.trim();
    if (!/^\d+$/.test(trimmedMax)) {
      setMaxResultsError(t("search.error.invalidMaxResults"));
      showToast("error", t("search.error.invalidMaxResults"));
      return;
    }
    const maxResults = Number.parseInt(trimmedMax, 10);
    if (!isValidMaxResults(maxResults)) {
      setMaxResultsError(t("search.error.invalidMaxResults"));
      showToast("error", t("search.error.invalidMaxResults"));
      return;
    }
    const sanitized = parseCustomEngines(JSON.stringify(draft.customEngines));
    if (sanitized.length !== draft.customEngines.length) {
      setCustomError(t("search.error.customEngineInvalid"));
      showToast("error", t("search.error.customEngineInvalid"));
      return;
    }
    setSaving(true);
    try {
      await saveConfig({ ...draft, customEngines: sanitized, maxResults });
      setMaxResultsText(String(maxResults));
      showToast("success", t("search.settings.saved"));
    } catch (err) {
      setSaveError(errorMessage(err));
      showToast("error", t("search.error.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex max-w-[720px] flex-col gap-sp-4" data-testid="search-settings-tab">
      <SettingField label={t("search.settings.provider")}>
        <Select
          aria-label={t("search.settings.provider")}
          options={SEARCH_PROVIDERS.map((p) => ({ value: p.id, label: providerLabel(p.id, t) }))}
          value={draft.provider}
          onChange={(v) => setDraft((d) => ({ ...d, provider: v }))}
        />
      </SettingField>

      {draft.provider === "duckduckgo" && (
        <p data-testid="search-free-note" className="text-fs-12 text-ink-mute">
          {t("search.settings.freeNote")}
        </p>
      )}

      {draft.provider === "searxng" && (
        <div className="flex flex-col gap-sp-3">
          <SettingField label={t("search.settings.searxngUrl")}>
            <Input
              aria-label={t("search.settings.searxngUrl")}
              value={draft.searxngUrl}
              onChange={(e) => setDraft((d) => ({ ...d, searxngUrl: e.target.value }))}
              autoComplete="off"
            />
          </SettingField>
          <SettingField label={t("search.settings.searxngUsername")}>
            <Input
              aria-label={t("search.settings.searxngUsername")}
              value={draft.searxngUsername}
              onChange={(e) => setDraft((d) => ({ ...d, searxngUsername: e.target.value }))}
              autoComplete="off"
            />
          </SettingField>
          <SettingField label={t("search.settings.searxngPassword")}>
            <Input
              type="password"
              aria-label={t("search.settings.searxngPassword")}
              value={draft.searxngPassword}
              onChange={(e) => setDraft((d) => ({ ...d, searxngPassword: e.target.value }))}
              autoComplete="off"
            />
          </SettingField>
          <SettingField label={t("search.settings.searxngEngines")}>
            <Input
              aria-label={t("search.settings.searxngEngines")}
              value={draft.searxngEngines}
              onChange={(e) => setDraft((d) => ({ ...d, searxngEngines: e.target.value }))}
              autoComplete="off"
            />
          </SettingField>
        </div>
      )}

      {showKeyField && (
        <SettingField
          label={`${providerLabel(draft.provider, t)} · ${t("search.settings.apiKey")}`}
        >
          <Input
            type="password"
            aria-label={t("search.settings.apiKey")}
            value={draft.keys[draft.provider] ?? ""}
            invalid={false}
            hint={
              providerInfo?.keyOptional === true
                ? t("search.settings.firecrawlOptional")
                : undefined
            }
            onChange={(e) =>
              setDraft((d) => ({
                ...d,
                keys: { ...d.keys, [d.provider]: e.target.value },
              }))
            }
            autoComplete="off"
          />
        </SettingField>
      )}

      <SettingField label={t("search.settings.maxResults")}>
        <Input
          type="number"
          min={SEARCH_MAX_RESULTS_MIN}
          max={SEARCH_MAX_RESULTS_MAX}
          step={1}
          aria-label={t("search.settings.maxResults")}
          value={maxResultsText}
          invalid={maxResultsError !== ""}
          hint={maxResultsError !== "" ? maxResultsError : undefined}
          onChange={(e) => {
            setMaxResultsText(e.target.value);
            if (maxResultsError !== "") setMaxResultsError("");
          }}
        />
      </SettingField>

      <Switch
        checked={draft.aiSummary}
        onChange={(checked) => setDraft((d) => ({ ...d, aiSummary: checked }))}
        label={t("search.settings.aiSummary")}
        ariaLabel={t("search.settings.aiSummary")}
      />

      <SettingField label={t("search.settings.defaultEngine")}>
        <Select
          aria-label={t("search.settings.defaultEngine")}
          options={engineOptions}
          value={draft.engine}
          onChange={(v) => setDraft((d) => ({ ...d, engine: v }))}
        />
      </SettingField>

      <div className="flex flex-col gap-sp-2">
        <span className="text-fs-13 font-semibold text-ink">
          {t("search.settings.customEngines")}
        </span>
        {draft.customEngines.length > 0 && (
          <ul className="flex flex-col gap-sp-2">
            {draft.customEngines.map((engine) => (
              <li
                key={engine.id}
                data-testid="search-custom-engine-row"
                className="flex items-end gap-sp-2"
              >
                <div className="w-40">
                  <Input
                    aria-label={`${t("search.settings.customName")} ${engine.name}`}
                    value={engine.name}
                    onChange={(e) => updateCustomEngine(engine.id, { name: e.target.value })}
                    autoComplete="off"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={`${t("search.settings.customTemplate")} ${engine.name}`}
                    value={engine.template}
                    onChange={(e) => updateCustomEngine(engine.id, { template: e.target.value })}
                    autoComplete="off"
                  />
                </div>
                <IconButton
                  size="sm"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  label={t("search.settings.removeEngine", { name: engine.name })}
                  onClick={() => removeCustomEngine(engine.id)}
                />
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-sp-2">
          <div className="w-40">
            <Input
              data-testid="search-custom-new-name"
              aria-label={t("search.settings.customName")}
              value={newName}
              placeholder={t("search.settings.customName")}
              invalid={customError !== ""}
              onChange={(e) => {
                setNewName(e.target.value);
                if (customError !== "") setCustomError("");
              }}
              autoComplete="off"
            />
          </div>
          <div className="min-w-0 flex-1">
            <Input
              data-testid="search-custom-new-template"
              aria-label={t("search.settings.customTemplate")}
              value={newTemplate}
              placeholder={t("search.settings.customTemplate")}
              invalid={customError !== ""}
              onChange={(e) => {
                setNewTemplate(e.target.value);
                if (customError !== "") setCustomError("");
              }}
              autoComplete="off"
            />
          </div>
          <Button
            variant="ghost"
            size="sm"
            data-testid="search-custom-add"
            onClick={addCustomEngine}
          >
            {t("search.settings.addEngine")}
          </Button>
        </div>
        {customError !== "" && (
          <p role="alert" data-testid="search-custom-error" className="text-fs-11 text-danger">
            {customError}
          </p>
        )}
      </div>

      <div className="flex items-center gap-sp-3">
        <Button loading={saving} onClick={() => void save()}>
          {t("search.settings.save")}
        </Button>
        {saveError !== "" && (
          <span role="alert" data-testid="search-save-error" className="text-fs-12 text-danger">
            {saveError}
          </span>
        )}
      </div>
    </div>
  );
}

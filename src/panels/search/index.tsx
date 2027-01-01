// panels/search/index.tsx — 搜索面板（W7-C；PanelModule 默认导出 PanelProps 组件）。
// 两个页签：
//   · 搜索：内嵌聚合（17 家服务商，searchWeb/search）/ 跳转式（通用 5 + 站内 6 + 自定义引擎，host.opener）、
//     结果列表、失败跳转兜底、AI 摘要（辅助模型）、搜索历史（v6/files/search/history.json）；
//   · 设置：17 家服务商一览、当前服务商与密钥（只显示 configured/masked）、SearXNG、最大结果数、AI 摘要开关、
//     默认跳转引擎、自定义引擎增删改（草稿本地编辑，点保存才 searchWeb/saveConfig）。
// 内核调用一律经 props.kernel（P0 契约 FC-02）；外部打开经 props.host.opener；提示经壳 uiServices。

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { RefreshCw, Search as SearchIcon } from "lucide-react";
import { Button } from "@/ui/primitives/Button";
import { ErrorState, LoadingState } from "@/ui/kit";
import type { JsonObject, JsonValue } from "@/kernel/types";
import type { PanelProps } from "../types";
import { useSearchT } from "./i18n";
import {
  parseCatalog,
  parseConfigSnapshot,
  type KeyStates,
  type SearchCatalog,
  type SearchConfigPatch,
  type SearchConfigSnapshot,
  type SearchKeysPatch,
  type SearchWebConfig,
} from "./model";
import { useSearchRunner } from "./useSearchRunner";
import { SearchTab } from "./SearchTab";
import { SettingsTab } from "./SettingsTab";
import css from "./SearchPanel.module.css";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function patchToJson(patch: SearchConfigPatch): JsonObject {
  const out: JsonObject = {};
  if (patch.provider !== undefined) out.provider = patch.provider;
  if (patch.mode !== undefined) out.mode = patch.mode;
  if (patch.searxngUrl !== undefined) out.searxngUrl = patch.searxngUrl;
  if (patch.searxngUsername !== undefined) out.searxngUsername = patch.searxngUsername;
  if (patch.searxngEngines !== undefined) out.searxngEngines = patch.searxngEngines;
  if (patch.engine !== undefined) out.engine = patch.engine;
  if (patch.customEngines !== undefined) {
    out.customEngines = patch.customEngines.map((e) => ({
      id: e.id,
      name: e.name,
      template: e.template,
    }));
  }
  if (patch.aiSummary !== undefined) out.aiSummary = patch.aiSummary;
  if (patch.maxResults !== undefined) out.maxResults = patch.maxResults;
  return out;
}

async function saveSearchConfigRpc(
  kernel: PanelProps["kernel"],
  patch: SearchConfigPatch,
  keysPatch?: SearchKeysPatch
): Promise<SearchConfigSnapshot> {
  const request: JsonObject = {};
  const patchJson = patchToJson(patch);
  if (Object.keys(patchJson).length > 0) request.patch = patchJson;
  if (keysPatch !== undefined && Object.keys(keysPatch).length > 0) {
    const keysJson: JsonObject = {};
    for (const [key, value] of Object.entries(keysPatch)) keysJson[key] = value;
    request.keys = keysJson;
  }
  const raw = await kernel.rpc<JsonValue>("searchWeb", "saveConfig", { request });
  return parseConfigSnapshot(raw);
}

export default function SearchPanel(props: PanelProps): ReactNode {
  const { kernel, host, i18n, params } = props;
  const t = useSearchT(i18n);

  const [tab, setTab] = useState<"search" | "settings">("search");
  const [reloadKey, setReloadKey] = useState(0);
  const [phase, setPhase] = useState<"loading" | "error" | "ready">("loading");
  const [loadError, setLoadError] = useState("");
  const [catalog, setCatalog] = useState<SearchCatalog | null>(null);
  const [config, setConfig] = useState<SearchWebConfig | null>(null);
  const [keys, setKeys] = useState<KeyStates>({});

  // 加载服务商目录 + 当前配置（失败 → 错误态 + 重试）。
  // 初始态即 loading；重试由按钮在事件处理里切回 loading 再递增 reloadKey，effect 内只在回调里 setState。
  useEffect(() => {
    let alive = true;
    Promise.all([
      kernel.rpc<JsonValue>("searchWeb", "listProviders", {}).then(parseCatalog),
      kernel.rpc<JsonValue>("searchWeb", "getConfig", {}).then(parseConfigSnapshot),
    ])
      .then(([cat, snap]) => {
        if (!alive) return;
        setCatalog(cat);
        setConfig(snap.config);
        setKeys(snap.keys);
        setPhase("ready");
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setLoadError(errorText(e));
        setPhase("error");
      });
    return () => {
      alive = false;
    };
  }, [kernel, reloadKey]);

  const runner = useSearchRunner({ kernel, host, config, t });
  const { setQuery: setRunnerQuery, submit: submitRunner, clearResults: clearRunner } = runner;

  // 深链 ?q=（命令面板「全库搜索」→ `#/search?q=<词>`，与 translate 的 ?to=&text= 同模式）：
  // 配置就绪后预填搜索框并按现有搜索逻辑（useSearchRunner.submit：内嵌/跳转/历史）自动搜一次；
  // 查询串变化时同步（新 q 重新搜索，q 被移除则清空输入与结果）；同一 q 不重复触发（配置后续变化不回放）。
  const deepLinkQ = params.get("q") ?? "";
  const appliedQRef = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== "ready" || config === null) return;
    if (appliedQRef.current === deepLinkQ) return;
    const first = appliedQRef.current === null;
    appliedQRef.current = deepLinkQ;
    const q = deepLinkQ.trim();
    if (q !== "") {
      setRunnerQuery(q);
      submitRunner(q);
    } else if (!first) {
      setRunnerQuery("");
      clearRunner();
    }
  }, [phase, config, deepLinkQ, setRunnerQuery, submitRunner, clearRunner]);

  /** 搜索页切换模式/服务商/引擎：先乐观更新（并清结果），失败回滚并重新抛出由调用方 toast。 */
  const applyConfigPatch = useCallback(
    async (current: SearchWebConfig, patch: SearchConfigPatch): Promise<void> => {
      setConfig({ ...current, ...patch });
      try {
        const snap = await saveSearchConfigRpc(kernel, patch);
        setConfig(snap.config);
        setKeys(snap.keys);
      } catch (e) {
        setConfig(current);
        throw e;
      }
    },
    [kernel]
  );

  /** 设置页保存：等内核确认后以返回的配置覆盖本地态。 */
  const saveSettings = useCallback(
    async (
      patch: SearchConfigPatch,
      keysPatch?: SearchKeysPatch
    ): Promise<SearchConfigSnapshot> => {
      const snap = await saveSearchConfigRpc(kernel, patch, keysPatch);
      setConfig(snap.config);
      setKeys(snap.keys);
      return snap;
    },
    [kernel]
  );

  return (
    <section className={css.root} data-testid="panel-search" data-panel-id="search">
      <header className={css.header}>
        <div className={css.heading}>
          <h1 className={css.title}>
            <SearchIcon size={18} aria-hidden="true" />
            {t("panels.search.title")}
          </h1>
          <p className={css.subtitle}>{t("panels.search.subtitle")}</p>
        </div>
        {phase === "ready" && (
          <div className={css.tabs} role="tablist" aria-label={t("panels.search.tabsLabel")}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "search"}
              data-testid="search-tab-button"
              className={clsx(css.tab, tab === "search" && css.tabActive)}
              onClick={() => {
                setTab("search");
              }}
            >
              {t("panels.search.tab.search")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "settings"}
              data-testid="search-tab-settings-button"
              className={clsx(css.tab, tab === "settings" && css.tabActive)}
              onClick={() => {
                setTab("settings");
              }}
            >
              {t("panels.search.tab.settings")}
            </button>
          </div>
        )}
      </header>

      {phase === "loading" && (
        <div className={css.center}>
          <LoadingState label={t("panels.search.loading")} testId="search-loading-config" />
        </div>
      )}

      {phase === "error" && (
        <div className={css.center}>
          <ErrorState
            title={t("panels.search.loadFailed")}
            message={loadError}
            testId="search-load-error"
            actions={
              <Button
                variant="outline"
                icon={<RefreshCw size={14} aria-hidden="true" />}
                data-testid="search-retry"
                onClick={() => {
                  setPhase("loading");
                  setLoadError("");
                  setReloadKey((n) => n + 1);
                }}
              >
                {t("panels.search.retry")}
              </Button>
            }
          />
        </div>
      )}

      {phase === "ready" && catalog !== null && config !== null && (
        <div className={css.body}>
          {tab === "search" ? (
            <SearchTab
              host={host}
              t={t}
              config={config}
              catalog={catalog}
              runner={runner}
              applyConfigPatch={applyConfigPatch}
            />
          ) : (
            <SettingsTab
              catalog={catalog}
              config={config}
              keys={keys}
              t={t}
              saveSettings={saveSettings}
            />
          )}
        </div>
      )}
    </section>
  );
}

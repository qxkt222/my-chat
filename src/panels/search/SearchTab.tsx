// panels/search/SearchTab.tsx — 搜索页（W7-C）：搜索栏 + 结果列表 + 失败跳转兜底 + AI 摘要 + 历史。

import type { KeyboardEvent, ReactNode } from "react";
import { Globe, Search as SearchIcon, X } from "lucide-react";
import { Button } from "@/ui/primitives/Button";
import { SearchField } from "@/ui/primitives/SearchField";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import { uiServices } from "@/shell/ui-services";
import { buildJumpUrl, openExternalUrl, resolveJumpTemplate } from "@/lib/websearch/engines";
import type { PanelProps } from "../types";
import {
  SEARCH_HISTORY_VISIBLE,
  hostOf,
  jumpEngineOptions,
  type SearchCatalog,
  type SearchConfigPatch,
  type SearchWebConfig,
} from "./model";
import type { SearchT } from "./i18n";
import type { SearchRunner } from "./useSearchRunner";
import css from "./SearchPanel.module.css";

export interface SearchTabProps {
  host: PanelProps["host"];
  t: SearchT;
  config: SearchWebConfig;
  catalog: SearchCatalog;
  runner: SearchRunner;
  applyConfigPatch: (current: SearchWebConfig, patch: SearchConfigPatch) => Promise<void>;
}

export function providerName(catalog: SearchCatalog, id: string): string {
  return catalog.providers.find((p) => p.id === id)?.name ?? id;
}

export function SearchTab(props: SearchTabProps): ReactNode {
  const { host, t, config, catalog, runner, applyConfigPatch } = props;

  const patchConfig = (patch: SearchConfigPatch) => {
    void applyConfigPatch(config, patch).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      uiServices.toast("error", t("panels.search.error.configRejected", { message }));
    });
  };

  const openUrl = (url: string) => {
    void openExternalUrl(host.opener, url).then((ok) => {
      if (!ok) uiServices.toast("error", t("panels.search.openFailed"));
    });
  };

  const jumpWith = (template: string | null, query: string) => {
    if (template === null) {
      uiServices.toast("error", t("panels.search.error.engineMissing"));
      return;
    }
    openUrl(buildJumpUrl(template, query));
  };

  const providerOptions = catalog.providers.map((p) => ({ value: p.id, label: p.name }));
  const engineOptions = jumpEngineOptions(catalog.engines, config.customEngines, {
    general: t("panels.search.engineGroup.general"),
    site: t("panels.search.engineGroup.site"),
    custom: t("panels.search.engineGroup.custom"),
  });
  const fallbackEngines = [...catalog.engines, ...config.customEngines];

  // 回车提交（含搜索中再次回车发起新搜索、丢弃旧请求）；SearchField 不暴露 onKeyDown，挂在包裹层冒泡处理。
  const onQueryKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      runner.submit();
    }
  };

  const searching = runner.status === "searching";

  return (
    <div className={css.tabBody} data-testid="search-tab">
      <div role="search" className={css.searchBar}>
        <div className={css.searchInputWrap} onKeyDown={onQueryKeyDown}>
          <SearchField
            data-testid="search-input"
            placeholder={t("panels.search.placeholder")}
            aria-label={t("panels.search.placeholder")}
            value={runner.query}
            onChange={runner.setQuery}
            clearLabel={t("panels.search.clearInput")}
            onClear={() => {
              runner.setQuery("");
            }}
            className={css.searchField}
          />
        </div>
        <label className={css.inlineField}>
          <span className={css.fieldLabel}>{t("panels.search.modeLabel")}</span>
          <select
            className={css.select}
            aria-label={t("panels.search.modeLabel")}
            data-testid="search-mode"
            value={config.mode}
            onChange={(event) => {
              const nextMode = event.target.value === "jump" ? "jump" : "inline";
              if (nextMode === config.mode) return;
              // 切换模式后旧结果/状态/摘要不再对应
              runner.clearResults();
              patchConfig({ mode: nextMode });
            }}
          >
            <option value="inline">{t("panels.search.mode.inline")}</option>
            <option value="jump">{t("panels.search.mode.jump")}</option>
          </select>
        </label>
        {config.mode === "inline" ? (
          <label className={css.inlineField}>
            <span className={css.fieldLabel}>{t("panels.search.providerLabel")}</span>
            <select
              className={css.select}
              aria-label={t("panels.search.providerLabel")}
              data-testid="search-provider"
              value={config.provider}
              onChange={(event) => {
                const nextProvider = event.target.value;
                if (nextProvider === config.provider) return;
                runner.clearResults();
                patchConfig({ provider: nextProvider });
              }}
            >
              {providerOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className={css.inlineField}>
            <span className={css.fieldLabel}>{t("panels.search.engineLabel")}</span>
            <select
              className={css.select}
              aria-label={t("panels.search.engineLabel")}
              data-testid="search-engine"
              value={config.engine}
              onChange={(event) => {
                const nextEngine = event.target.value;
                if (nextEngine === config.engine) return;
                patchConfig({ engine: nextEngine });
              }}
            >
              {engineOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <Button
          variant="primary"
          icon={<SearchIcon size={14} aria-hidden="true" />}
          data-testid="search-submit"
          disabled={searching || runner.query.trim() === ""}
          onClick={() => {
            runner.submit();
          }}
        >
          {searching ? t("panels.search.searching") : t("panels.search.searchButton")}
        </Button>
      </div>

      {searching && <LoadingState label={t("panels.search.searching")} testId="search-loading" />}

      {runner.status === "idle" && (
        <EmptyState
          icon={<SearchIcon size={24} aria-hidden="true" />}
          title={t("panels.search.empty.title")}
          description={t("panels.search.empty.description")}
          testId="search-empty"
        />
      )}

      {runner.status === "fallback" && (
        <div className={css.errorArea} data-testid="search-error-area">
          <ErrorState
            title={t("panels.search.error.title")}
            message={runner.error?.message ?? ""}
            {...(runner.error?.code !== undefined && runner.error.code !== ""
              ? { code: runner.error.code }
              : {})}
            testId="search-error"
          />
          <div className={css.fallbackCard} data-testid="search-fallback">
            <p className={css.fallbackTitle}>{t("panels.search.fallback.title")}</p>
            <p className={css.fallbackHint}>{t("panels.search.fallback.hint")}</p>
            <div className={css.fallbackEngines}>
              {fallbackEngines.map((engine) => (
                <Button
                  key={engine.id}
                  variant="ghost"
                  size="sm"
                  data-testid={`search-jump-${engine.id}`}
                  onClick={() => {
                    jumpWith(resolveJumpTemplate(engine.id, config.customEngines), runner.query);
                  }}
                >
                  {engine.name}
                </Button>
              ))}
            </div>
          </div>
        </div>
      )}

      {runner.status === "done" && (
        <section
          aria-label={t("panels.search.resultsLabel")}
          data-testid="search-results"
          className={css.section}
        >
          <div className={css.sectionHead}>
            <span className={css.sectionTitle}>
              {providerName(catalog, runner.response?.provider ?? config.provider)}
            </span>
            <span className={css.metaText}>
              {t("panels.search.resultCount", { n: runner.results.length })}
              {runner.response !== null && runner.response.tookMs > 0
                ? ` · ${t("panels.search.tookMs", { ms: Math.round(runner.response.tookMs) })}`
                : ""}
            </span>
            {runner.response?.truncated === true && (
              <span className={css.warnText} data-testid="search-truncated">
                {t("panels.search.truncated")}
              </span>
            )}
          </div>
          {runner.results.length === 0 ? (
            <EmptyState
              icon={<Globe size={24} aria-hidden="true" />}
              title={t("panels.search.noResults.title")}
              description={t("panels.search.noResults.description")}
              testId="search-no-results"
            />
          ) : (
            <ul className={css.resultList}>
              {runner.results.map((item, index) => {
                const hostName = hostOf(item.url);
                return (
                  <li
                    key={`${item.url}-${index}`}
                    data-testid="search-result-item"
                    className={css.resultCard}
                  >
                    <div className={css.resultHead}>
                      <button
                        type="button"
                        className={css.resultTitle}
                        title={item.url}
                        onClick={() => {
                          openUrl(item.url);
                        }}
                      >
                        {item.title !== "" ? item.title : item.url}
                      </button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid="search-result-open"
                        onClick={() => {
                          openUrl(item.url);
                        }}
                      >
                        {t("panels.search.openInHost", { host: hostName })}
                      </Button>
                    </div>
                    <div className={css.resultHost}>{hostName}</div>
                    {item.snippet !== "" && <p className={css.resultSnippet}>{item.snippet}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {config.aiSummary && (
        <section data-testid="search-summary" className={css.summaryCard}>
          <div className={css.sectionHead}>
            <h3 className={css.sectionTitle}>{t("panels.search.summary.title")}</h3>
            <Button
              variant="ghost"
              size="sm"
              data-testid="search-summary-regenerate"
              disabled={runner.summary.status === "loading"}
              onClick={() => {
                runner.runSummary();
              }}
            >
              {t("panels.search.summary.regenerate")}
            </Button>
          </div>
          {runner.summary.status === "loading" && (
            <LoadingState
              label={t("panels.search.summary.loading")}
              testId="search-summary-loading"
            />
          )}
          {runner.summary.status === "done" && (
            <p data-testid="search-summary-text" className={css.summaryText}>
              {runner.summary.text}
            </p>
          )}
          {runner.summary.status === "error" && (
            <p role="alert" data-testid="search-summary-error" className={css.errorText}>
              {runner.summary.error !== ""
                ? runner.summary.error
                : t("panels.search.summary.failed")}
              {runner.summary.code !== "" ? ` (${runner.summary.code})` : ""}
            </p>
          )}
        </section>
      )}

      {runner.history.length > 0 && (
        <section data-testid="search-history" className={css.section}>
          <div className={css.sectionHead}>
            <h3 className={css.sectionTitle}>{t("panels.search.history.title")}</h3>
            <Button
              variant="ghost"
              size="sm"
              data-testid="search-history-clear"
              onClick={() => {
                runner.clearHistory();
              }}
            >
              {t("panels.search.history.clear")}
            </Button>
          </div>
          <ul className={css.historyList}>
            {runner.history.slice(0, SEARCH_HISTORY_VISIBLE).map((entry) => (
              <li key={entry.q} className={css.historyRow} data-testid="search-history-item">
                <button
                  type="button"
                  className={css.historyQuery}
                  onClick={() => {
                    runner.submit(entry.q);
                  }}
                >
                  {entry.q}
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<X size={12} aria-hidden="true" />}
                  aria-label={t("panels.search.history.remove", { q: entry.q })}
                  onClick={() => {
                    runner.removeHistory(entry.q);
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

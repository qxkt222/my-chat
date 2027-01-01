// panels/knowledge/SearchTab.tsx — 「检索调试」tab：查询 → 命中分块/分数/打分类型 + 注入上下文预览。
// 数据源：knowledge/search · knowledge/buildContext · knowledge/listBases（范围过滤）（wire 形状见 api.ts 头注）。
// 说明：内核只返回归一化分数（0..1）与 score_kind（bm25 / cosine / rrf）；BM25/向量中间量不随 wire 返回。
import { useEffect, useState, type ReactNode } from "react";
import { Button, Checkbox, Input, Tag } from "@/ui/primitives";
import { ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import type { PanelNavigate } from "../types";
import * as api from "./api";
import * as logic from "./logic";
import { DegradeView } from "./DegradeView";
import type { KnowledgeT } from "./i18n";
import type {
  BuildContextResult,
  DegradeKind,
  KnowledgeBase,
  KnowledgeErrorInfo,
  SearchHit,
  SearchMode,
  SearchOptions,
} from "./types";
import css from "./knowledge.module.css";

export interface SearchTabProps {
  kernel: KernelClient;
  navigate: PanelNavigate;
  t: KnowledgeT;
}

export function SearchTab({ kernel, navigate, t }: SearchTabProps): ReactNode {
  // ── 知识库范围（可选过滤）──
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [basesStatus, setBasesStatus] = useState<"loading" | "ready" | "error">("loading");
  const [basesError, setBasesError] = useState<KnowledgeErrorInfo | null>(null);
  const [basesNonce, setBasesNonce] = useState(0);
  const [degrade, setDegrade] = useState<DegradeKind>(null);

  // ── 查询表单 ──
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<SearchMode>("hybrid");
  const [topK, setTopK] = useState("5");
  const [kbIds, setKbIds] = useState<string[]>([]);
  const [provider, setProvider] = useState<"keyword" | "openai">("keyword");
  const [embedBaseUrl, setEmbedBaseUrl] = useState("");
  const [embedModel, setEmbedModel] = useState("");
  const [embedCred, setEmbedCred] = useState("");

  // ── 结果 ──
  const [running, setRunning] = useState<"search" | "context" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [context, setContext] = useState<BuildContextResult | null>(null);

  useEffect(() => {
    let stale = false;
    api.listBases(kernel).then(
      (res) => {
        if (stale) return;
        setBases(res);
        setBasesStatus("ready");
        setBasesError(null);
      },
      (err: unknown) => {
        if (stale) return;
        const info = logic.toErrorInfo(err);
        setBasesError(info);
        setBasesStatus("error");
        const dg = logic.classifyDegrade(info.code, info.message);
        if (dg !== null) setDegrade(dg);
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, basesNonce]);

  const reloadBases = (): void => {
    setBasesStatus("loading");
    setBasesNonce((n) => n + 1);
  };

  const prepare = (): { query: string; options: SearchOptions } | null => {
    const q = query.trim();
    if (q === "") {
      setFormError(t("panel.knowledge.search.queryRequired"));
      return null;
    }
    const topKNum = logic.parseTopK(topK);
    if (topKNum === null) {
      setFormError(t("panel.knowledge.search.invalidOptions"));
      return null;
    }
    const embed =
      provider === "openai"
        ? logic.buildEmbedConfig({
            baseURL: embedBaseUrl,
            model: embedModel,
            credentialRef: embedCred,
          })
        : undefined;
    const params: logic.SearchParams = { kbIds, mode, topK: topKNum, provider };
    if (embed !== undefined) params.embed = embed;
    return { query: q, options: logic.buildSearchOptions(params) };
  };

  const runSearch = async (): Promise<void> => {
    setFormError(null);
    const prepared = prepare();
    if (prepared === null) return;
    setRunning("search");
    try {
      const res = await api.search(kernel, prepared.query, prepared.options);
      setHits(res);
      setDegrade((cur) => (cur === "credential" || cur === "schemaTooNew" ? null : cur));
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null) setDegrade(dg);
      setHits(null);
      setFormError(logic.describeError(err));
    } finally {
      setRunning(null);
    }
  };

  const runContext = async (): Promise<void> => {
    setFormError(null);
    const prepared = prepare();
    if (prepared === null) return;
    setRunning("context");
    try {
      const res = await api.buildContext(kernel, prepared.query, prepared.options);
      setContext(res);
      setDegrade((cur) => (cur === "credential" || cur === "schemaTooNew" ? null : cur));
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null) setDegrade(dg);
      setContext(null);
      setFormError(logic.describeError(err));
    } finally {
      setRunning(null);
    }
  };

  const toggleKb = (id: string, next: boolean): void => {
    setKbIds((prev) =>
      next ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)
    );
  };

  if (basesStatus === "error" && degrade === "kernel") {
    return (
      <div className={css.body} data-testid="knowledge-search-tab">
        <DegradeView kind="kernel" t={t} onRetry={reloadBases} testId="knowledge-degrade-kernel" />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="knowledge-search-tab">
      {degrade !== null ? (
        <DegradeView
          kind={degrade}
          t={t}
          navigate={navigate}
          onRetry={reloadBases}
          testId={`knowledge-degrade-${degrade}`}
        />
      ) : null}

      <div className={css.sectionHeader}>
        <div className={css.header}>
          <h3 className={css.cardTitle}>{t("panel.knowledge.search.title")}</h3>
          <p className={css.hint}>{t("panel.knowledge.search.subtitle")}</p>
        </div>
      </div>

      <div className={css.card} data-testid="knowledge-search-form">
        <div className={css.formGrid}>
          <div className={`${css.field} ${css.fieldWide}`}>
            <label className={css.label} htmlFor="knowledge-search-query">
              {t("panel.knowledge.search.query")}
            </label>
            <Input
              id="knowledge-search-query"
              data-testid="knowledge-search-query"
              value={query}
              placeholder={t("panel.knowledge.search.queryPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="knowledge-search-mode">
              {t("panel.knowledge.search.mode")}
            </label>
            <select
              id="knowledge-search-mode"
              className={css.select}
              data-testid="knowledge-search-mode"
              value={mode}
              onChange={(event) => setMode(logic.normalizeMode(event.target.value))}
            >
              <option value="hybrid">{t("panel.knowledge.search.mode.hybrid")}</option>
              <option value="keyword">{t("panel.knowledge.search.mode.keyword")}</option>
              <option value="vector">{t("panel.knowledge.search.mode.vector")}</option>
            </select>
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="knowledge-search-topk">
              {t("panel.knowledge.search.topK")}
            </label>
            <Input
              id="knowledge-search-topk"
              data-testid="knowledge-search-topk"
              inputMode="numeric"
              value={topK}
              onChange={(event) => setTopK(event.target.value)}
            />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="knowledge-search-provider">
              {t("panel.knowledge.search.provider")}
            </label>
            <select
              id="knowledge-search-provider"
              className={css.select}
              data-testid="knowledge-search-provider"
              value={provider}
              onChange={(event) => setProvider(logic.normalizeProvider(event.target.value))}
            >
              <option value="keyword">{t("panel.knowledge.import.providerKeyword")}</option>
              <option value="openai">{t("panel.knowledge.import.providerOpenai")}</option>
            </select>
          </div>
          {provider === "openai" ? (
            <>
              <div className={css.field}>
                <label className={css.label} htmlFor="knowledge-search-embed-base-url">
                  {t("panel.knowledge.import.embedBaseUrl")}
                </label>
                <Input
                  id="knowledge-search-embed-base-url"
                  data-testid="knowledge-search-embed-base-url"
                  value={embedBaseUrl}
                  placeholder="https://api.openai.com/v1"
                  onChange={(event) => setEmbedBaseUrl(event.target.value)}
                />
              </div>
              <div className={css.field}>
                <label className={css.label} htmlFor="knowledge-search-embed-model">
                  {t("panel.knowledge.import.embedModel")}
                </label>
                <Input
                  id="knowledge-search-embed-model"
                  data-testid="knowledge-search-embed-model"
                  value={embedModel}
                  placeholder="text-embedding-3-small"
                  onChange={(event) => setEmbedModel(event.target.value)}
                />
              </div>
              <div className={css.field}>
                <label className={css.label} htmlFor="knowledge-search-embed-cred">
                  {t("panel.knowledge.import.embedCredentialRef")}
                </label>
                <Input
                  id="knowledge-search-embed-cred"
                  data-testid="knowledge-search-embed-cred"
                  value={embedCred}
                  placeholder="MYCHAT_MODEL_OPENAI"
                  onChange={(event) => setEmbedCred(event.target.value)}
                />
              </div>
            </>
          ) : null}
          <div className={`${css.field} ${css.fieldWide}`}>
            <span className={css.label}>{t("panel.knowledge.search.kbFilter")}</span>
            <div className={css.checks} data-testid="knowledge-search-kb-list">
              {basesStatus === "loading" ? (
                <LoadingState
                  label={t("panel.knowledge.loading")}
                  testId="knowledge-search-bases-loading"
                />
              ) : basesStatus === "error" ? (
                <ErrorState
                  title={t("panel.knowledge.loadFailed")}
                  code={basesError?.code ?? ""}
                  message={basesError?.message ?? ""}
                  testId="knowledge-search-bases-error"
                  actions={
                    <Button size="sm" variant="outline" onClick={reloadBases}>
                      {t("panel.knowledge.retry")}
                    </Button>
                  }
                />
              ) : bases.length === 0 ? (
                <span className={css.hint}>{t("panel.knowledge.search.kbAll")}</span>
              ) : (
                bases.map((base) => (
                  <span key={base.id} data-testid={`knowledge-search-kb-${base.id}`}>
                    <Checkbox
                      checked={kbIds.includes(base.id)}
                      label={base.name}
                      onChange={(next) => toggleKb(base.id, next)}
                    />
                  </span>
                ))
              )}
            </div>
            <span className={css.hint} data-testid="knowledge-search-kb-hint">
              {t("panel.knowledge.search.kbAll")}
            </span>
          </div>
        </div>

        <div className={css.formActions}>
          <Button
            size="sm"
            variant="primary"
            data-testid="knowledge-search-run"
            disabled={running !== null}
            onClick={() => {
              void runSearch();
            }}
          >
            {running === "search"
              ? t("panel.knowledge.search.running")
              : t("panel.knowledge.search.run")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="knowledge-search-context"
            disabled={running !== null}
            onClick={() => {
              void runContext();
            }}
          >
            {running === "context"
              ? t("panel.knowledge.search.contextRunning")
              : t("panel.knowledge.search.context")}
          </Button>
        </div>

        {formError !== null ? (
          <p className={css.formError} data-testid="knowledge-search-error" role="alert">
            {formError}
          </p>
        ) : null}
        <p className={css.hint} data-testid="knowledge-search-note">
          {t("panel.knowledge.search.note")}
        </p>
      </div>

      {hits !== null ? (
        <section className={css.card} data-testid="knowledge-search-results">
          <div className={css.sectionHeader}>
            <h4 className={css.cardTitle}>
              {t("panel.knowledge.search.results", { n: hits.length })}
            </h4>
            <span className={css.count} data-testid="knowledge-search-count">
              {hits.length}
            </span>
          </div>
          {hits.length === 0 ? (
            <p className={css.hint} data-testid="knowledge-search-no-hit">
              {t("panel.knowledge.search.noHit")}
            </p>
          ) : (
            <ul className={css.list} data-testid="knowledge-search-hit-list">
              {hits.map((hit, index) => {
                const kindKey = logic.scoreKindKey(hit.score_kind);
                const kindLabel =
                  kindKey !== null
                    ? t(`panel.knowledge.search.scoreKind.${kindKey}`)
                    : hit.score_kind;
                return (
                  <li
                    key={`${hit.chunk_id}-${index}`}
                    className={css.hit}
                    data-testid={`knowledge-hit-${index}`}
                  >
                    <div className={css.hitHead}>
                      <span className={css.hitFile}>
                        {hit.file_name !== "" ? hit.file_name : hit.chunk_id}
                      </span>
                      {hit.kb_name !== "" ? <span className={css.hitKb}>{hit.kb_name}</span> : null}
                      <span className={css.hitScore} data-testid={`knowledge-hit-score-${index}`}>
                        {t("panel.knowledge.search.score")} {logic.formatScore(hit.score)}
                      </span>
                      <span data-testid={`knowledge-hit-kind-${index}`}>
                        <Tag tone="info">{kindLabel}</Tag>
                      </span>
                    </div>
                    <p className={css.hitContent}>{hit.content}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {context !== null ? (
        <section className={css.card} data-testid="knowledge-context-preview">
          <div className={css.sectionHeader}>
            <h4 className={css.cardTitle} data-testid="knowledge-context-meta">
              {t("panel.knowledge.search.contextTitle", {
                bytes: context.bytes,
                sources: context.sources.length,
              })}
            </h4>
            {context.truncated ? (
              <span data-testid="knowledge-context-truncated">
                <Tag tone="warning">{t("panel.knowledge.search.contextTruncated")}</Tag>
              </span>
            ) : null}
          </div>
          {context.text === "" ? (
            <p className={css.hint} data-testid="knowledge-context-empty">
              {t("panel.knowledge.search.contextEmpty")}
            </p>
          ) : (
            <pre className={css.pre} data-testid="knowledge-context-text">
              {context.text}
            </pre>
          )}
        </section>
      ) : null}
    </div>
  );
}

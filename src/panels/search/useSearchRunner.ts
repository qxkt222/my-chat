// panels/search/useSearchRunner.ts — 搜索页状态机（W7-C）：
//   · 内嵌聚合：kernel.rpc('searchWeb','search',{request:{query, provider, maxResults}})，失败转 fallback（跳转式兜底）；
//   · 跳转式：resolveJumpTemplate + buildJumpUrl + host.opener.openUrl（不调内核）。
//   · 历史：新搜索置顶（同词去重、上限 50），经 host.fs 落盘。
//   · AI 摘要：lib/websearch/summary.ts（辅助模型）；结果到达后若 config.aiSummary 自动触发。
// 并发序号（searchSeq / summarySeq）：await 返回后若已有更新请求（或 clearResults / 卸载）则丢弃旧响应。

import { useCallback, useEffect, useRef, useState } from "react";
import { uiServices } from "@/shell/ui-services";
import { buildJumpUrl, openExternalUrl, resolveJumpTemplate } from "@/lib/websearch/engines";
import { summarizeSearchResults } from "@/lib/websearch/summary";
import type { PanelProps } from "../types";
import { loadSearchHistory, saveSearchHistory } from "./history";
import {
  parseSearchResponse,
  pushSearchHistory,
  removeHistoryEntry,
  type SearchHistoryEntry,
  type SearchResultItem,
  type SearchWebConfig,
} from "./model";
import type { SearchT } from "./i18n";

export type SearchStatus = "idle" | "searching" | "done" | "fallback";

export interface SearchError {
  message: string;
  code: string;
}

export interface SummaryState {
  status: "idle" | "loading" | "done" | "error";
  text: string;
  error: string;
  code: string;
}

export interface SearchResponseMeta {
  provider: string;
  rawCount: number;
  truncated: boolean;
  tookMs: number;
}

export interface SearchRunner {
  query: string;
  status: SearchStatus;
  results: SearchResultItem[];
  response: SearchResponseMeta | null;
  error: SearchError | null;
  history: SearchHistoryEntry[];
  summary: SummaryState;
  setQuery: (q: string) => void;
  submit: (rawQuery?: string) => void;
  runSummary: () => void;
  clearResults: () => void;
  removeHistory: (q: string) => void;
  clearHistory: () => void;
}

const IDLE_SUMMARY: SummaryState = { status: "idle", text: "", error: "", code: "" };

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCode(err: unknown): string {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

export interface UseSearchRunnerOptions {
  kernel: PanelProps["kernel"];
  host: PanelProps["host"];
  config: SearchWebConfig | null;
  t: SearchT;
}

export function useSearchRunner(opts: UseSearchRunnerOptions): SearchRunner {
  const { kernel, host, config, t } = opts;

  const [query, setQueryState] = useState("");
  const queryRef = useRef("");
  const [status, setStatus] = useState<SearchStatus>("idle");
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [response, setResponse] = useState<SearchResponseMeta | null>(null);
  const [error, setError] = useState<SearchError | null>(null);
  const [summary, setSummary] = useState<SummaryState>(IDLE_SUMMARY);
  const [history, setHistoryState] = useState<SearchHistoryEntry[]>([]);
  const historyRef = useRef<SearchHistoryEntry[]>([]);
  const historyTouchedRef = useRef(false);
  const seqRef = useRef(0);
  const summarySeqRef = useRef(0);
  const aliveRef = useRef(true);

  // 卸载：丢弃在途响应回写
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
      summarySeqRef.current += 1;
    };
  }, []);

  // 历史：从 v6/files/search/history.json 读入（失败静默为空）。
  // 读盘完成前若用户已发起搜索/清空（historyTouched），以内存态为准，避免旧文件内容回写覆盖新操作。
  useEffect(() => {
    let alive = true;
    void loadSearchHistory(host).then((list) => {
      if (!alive || historyTouchedRef.current) return;
      historyRef.current = list;
      setHistoryState(list);
    });
    return () => {
      alive = false;
    };
  }, [host]);

  const setQuery = useCallback((q: string) => {
    queryRef.current = q;
    setQueryState(q);
  }, []);

  const commitHistory = useCallback(
    (next: SearchHistoryEntry[]) => {
      historyTouchedRef.current = true;
      historyRef.current = next;
      setHistoryState(next);
      void saveSearchHistory(host, next);
    },
    [host]
  );

  const runSummaryFor = useCallback(
    (q: string, rows: readonly SearchResultItem[]) => {
      const seq = ++summarySeqRef.current;
      if (rows.length === 0) {
        setSummary({
          status: "error",
          text: "",
          error: t("panels.search.error.noResults"),
          code: "",
        });
        return;
      }
      setSummary({ status: "loading", text: "", error: "", code: "" });
      void summarizeSearchResults(kernel, q, rows).then((outcome) => {
        if (seq !== summarySeqRef.current || !aliveRef.current) return;
        if (outcome.ok) {
          setSummary({ status: "done", text: outcome.text, error: "", code: "" });
        } else {
          setSummary({
            status: "error",
            text: "",
            error:
              outcome.error !== undefined && outcome.error !== ""
                ? outcome.error
                : t("panels.search.summary.failed"),
            code: outcome.code ?? "",
          });
        }
      });
    },
    [kernel, t]
  );

  const submit = useCallback(
    (rawQuery?: string) => {
      const q = (rawQuery ?? queryRef.current).trim();
      if (q === "") return;
      setQuery(q);
      const seq = ++seqRef.current;
      summarySeqRef.current += 1;
      commitHistory(pushSearchHistory(historyRef.current, q, Date.now()));
      if (config === null) return;

      if (config.mode === "jump") {
        const template = resolveJumpTemplate(config.engine, config.customEngines);
        if (template === null) {
          setError({ message: t("panels.search.error.engineMissing"), code: "" });
          setStatus("fallback");
          setResults([]);
          setResponse(null);
          setSummary(IDLE_SUMMARY);
          return;
        }
        setStatus("idle");
        setResults([]);
        setError(null);
        setResponse(null);
        setSummary(IDLE_SUMMARY);
        void openExternalUrl(host.opener, buildJumpUrl(template, q)).then((ok) => {
          if (!ok) uiServices.toast("error", t("panels.search.openFailed"));
        });
        return;
      }

      setStatus("searching");
      setResults([]);
      setError(null);
      setResponse(null);
      setSummary(IDLE_SUMMARY);
      const aiSummary = config.aiSummary;
      const provider = config.provider;
      kernel
        .rpc("searchWeb", "search", {
          request: { query: q, provider, maxResults: config.maxResults },
        })
        .then((raw) => {
          if (seq !== seqRef.current || !aliveRef.current) return;
          const res = parseSearchResponse(raw);
          setResults(res.results);
          setResponse({
            provider: res.provider !== "" ? res.provider : provider,
            rawCount: res.rawCount,
            truncated: res.truncated,
            tookMs: res.tookMs,
          });
          setStatus("done");
          if (aiSummary && res.results.length > 0) runSummaryFor(q, res.results);
        })
        .catch((e: unknown) => {
          if (seq !== seqRef.current || !aliveRef.current) return;
          setError({ message: errorText(e), code: errorCode(e) });
          setStatus("fallback");
        });
    },
    [config, host, kernel, t, commitHistory, runSummaryFor, setQuery]
  );

  const runSummary = useCallback(() => {
    runSummaryFor(queryRef.current.trim(), results);
  }, [results, runSummaryFor]);

  const clearResults = useCallback(() => {
    seqRef.current += 1;
    summarySeqRef.current += 1;
    setStatus("idle");
    setResults([]);
    setError(null);
    setResponse(null);
    setSummary(IDLE_SUMMARY);
  }, []);

  const removeHistory = useCallback(
    (q: string) => {
      commitHistory(removeHistoryEntry(historyRef.current, q));
    },
    [commitHistory]
  );

  const clearHistory = useCallback(() => {
    commitHistory([]);
  }, [commitHistory]);

  return {
    query,
    status,
    results,
    response,
    error,
    history,
    summary,
    setQuery,
    submit,
    runSummary,
    clearResults,
    removeHistory,
    clearHistory,
  };
}

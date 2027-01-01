// panels/roleplay/MemoryPanel.tsx — 记忆面板：`memory` ns 的 list / search / save / delete（docs/kernel-namespaces.md §memory）。
// 酒馆侧增删/检索长期记忆；注入由 kernel-memory 的 agent/pre-step 负责（不在此面板）。
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import {
  classifyError,
  errorDetailText,
  errorKindKey,
  normalizeMemoryHits,
  normalizeMemoryList,
} from "./logic";
import type { ClassifiedError, MemoryHit, MemoryView, RoleplayT } from "./types";
import css from "./roleplay.module.css";

export interface MemoryPanelProps {
  t: RoleplayT;
  kernel: KernelClient;
  onClose: () => void;
}

function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[,，]/)) {
    const tag = raw.trim();
    if (tag !== "" && !out.includes(tag)) out.push(tag);
  }
  return out;
}

export function MemoryPanel(props: MemoryPanelProps): ReactNode {
  const { t, kernel } = props;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [memories, setMemories] = useState<MemoryView[]>([]);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<MemoryHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [content, setContent] = useState("");
  const [tags, setTags] = useState("");
  const [weight, setWeight] = useState("1");
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  // 列表拉取：promise 回调里回填（react-hooks 规则允许 effect 内异步回调 setState）。
  useEffect(() => {
    const mine = ++seq.current;
    api.listMemories(kernel).then(
      (raw) => {
        if (seq.current !== mine) return;
        setMemories(normalizeMemoryList(raw));
        setPhase("ready");
      },
      (err: unknown) => {
        if (seq.current !== mine) return;
        setError(classifyError(err));
        setPhase("error");
      }
    );
    return () => {
      seq.current += 1;
    };
  }, [kernel, nonce]);

  /** 事件处理里调用：显示 loading 并重跑列表拉取 effect。 */
  const load = useCallback((): void => {
    setPhase("loading");
    setError(null);
    setNonce((n) => n + 1);
  }, []);

  const runSearch = (): void => {
    const q = query.trim();
    if (q === "" || busy) return;
    setBusy(true);
    setError(null);
    api.searchMemories(kernel, q, { topK: 10 }).then(
      (raw) => {
        setHits(normalizeMemoryHits(raw));
        setBusy(false);
      },
      (err: unknown) => {
        setError(classifyError(err));
        setBusy(false);
      }
    );
  };

  const addMemory = (): void => {
    const text = content.trim();
    if (text === "" || busy) return;
    const parsedWeight = Number.parseFloat(weight);
    const weightValue = Number.isFinite(parsedWeight) && parsedWeight > 0 ? parsedWeight : 1;
    setBusy(true);
    setError(null);
    api.saveMemory(kernel, { content: text, tags: parseTags(tags), weight: weightValue }).then(
      () => {
        setContent("");
        setTags("");
        setWeight("1");
        setBusy(false);
        load();
      },
      (err: unknown) => {
        setError(classifyError(err));
        setBusy(false);
      }
    );
  };

  const removeMemory = (id: string): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    api.deleteMemory(kernel, id).then(
      () => {
        setBusy(false);
        setMemories((prev) => prev.filter((m) => m.id !== id));
        setHits((prev) => (prev === null ? null : prev.filter((h) => h.id !== id)));
      },
      (err: unknown) => {
        setError(classifyError(err));
        setBusy(false);
      }
    );
  };

  const toggleMemory = (memory: MemoryView): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    api
      .saveMemory(kernel, {
        id: memory.id,
        content: memory.content,
        tags: memory.tags,
        weight: memory.weight,
        enabled: !memory.enabled,
      })
      .then(
        () => {
          setBusy(false);
          load();
        },
        (err: unknown) => {
          setError(classifyError(err));
          setBusy(false);
        }
      );
  };

  return (
    <div
      className={css.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={t("panel.roleplay.memory.title")}
      data-testid="rp-memory-panel"
    >
      <div className={css.dialog}>
        <header className={css.dialogHead}>
          <h3 className={css.dialogTitle}>{t("panel.roleplay.memory.title")}</h3>
          <button
            type="button"
            className={css.iconButton}
            data-testid="rp-memory-close"
            aria-label={t("panel.roleplay.close")}
            title={t("panel.roleplay.close")}
            onClick={props.onClose}
          >
            ✕
          </button>
        </header>
        <div className={css.dialogBody}>
          <p className={css.hint}>{t("panel.roleplay.memory.desc")}</p>

          {error !== null && (
            <div className={css.errorBanner} role="alert" data-testid="rp-memory-error">
              <div className={css.errorTitle}>{t(errorKindKey(error.kind))}</div>
              <div className={css.errorMessage}>{errorDetailText(error)}</div>
            </div>
          )}

          <section className={css.formSection} data-testid="rp-memory-search-section">
            <div className={css.inlineRow}>
              <input
                className={css.textInput}
                data-testid="rp-memory-query"
                value={query}
                placeholder={t("panel.roleplay.memory.searchPlaceholder")}
                aria-label={t("panel.roleplay.memory.searchPlaceholder")}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") runSearch();
                }}
              />
              <button
                type="button"
                className={css.primaryButton}
                data-testid="rp-memory-search"
                disabled={busy || query.trim() === ""}
                onClick={runSearch}
              >
                {t("panel.roleplay.memory.search")}
              </button>
              {hits !== null && (
                <button
                  type="button"
                  className={css.textButton}
                  data-testid="rp-memory-clear-search"
                  onClick={() => setHits(null)}
                >
                  {t("panel.roleplay.memory.clearSearch")}
                </button>
              )}
            </div>

            {hits !== null && (
              <div className={css.subSection} data-testid="rp-memory-results">
                <div className={css.subTitle}>
                  {t("panel.roleplay.memory.resultsTitle", { n: hits.length })}
                </div>
                {hits.length === 0 ? (
                  <p className={css.hint} data-testid="rp-memory-results-empty">
                    {t("panel.roleplay.memory.resultsEmpty")}
                  </p>
                ) : (
                  <ul className={css.plainList}>
                    {hits.map((hit) => (
                      <li
                        key={hit.id}
                        className={css.listCard}
                        data-testid={`rp-memory-hit-${hit.id}`}
                      >
                        <div className={css.listCardHead}>
                          <span className={css.scoreChip}>
                            {t("panel.roleplay.memory.score", { score: hit.score.toFixed(3) })}
                          </span>
                          {hit.tags.map((tag) => (
                            <span key={tag} className={css.tagChip}>
                              #{tag}
                            </span>
                          ))}
                        </div>
                        <div className={css.listCardBody}>{hit.content}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          <section className={css.formSection} data-testid="rp-memory-add-section">
            <div className={css.subTitle}>{t("panel.roleplay.memory.addTitle")}</div>
            <textarea
              className={css.textArea}
              data-testid="rp-memory-content"
              rows={2}
              value={content}
              placeholder={t("panel.roleplay.memory.contentPlaceholder")}
              aria-label={t("panel.roleplay.memory.contentPlaceholder")}
              onChange={(event) => setContent(event.currentTarget.value)}
            />
            <div className={css.inlineRow}>
              <input
                className={css.textInput}
                data-testid="rp-memory-tags"
                value={tags}
                placeholder={t("panel.roleplay.memory.tagsPlaceholder")}
                aria-label={t("panel.roleplay.memory.tagsPlaceholder")}
                onChange={(event) => setTags(event.currentTarget.value)}
              />
              <input
                className={css.numberInput}
                data-testid="rp-memory-weight"
                type="number"
                min={0}
                step={0.1}
                value={weight}
                aria-label={t("panel.roleplay.memory.weightLabel")}
                onChange={(event) => setWeight(event.currentTarget.value)}
              />
              <button
                type="button"
                className={css.primaryButton}
                data-testid="rp-memory-add"
                disabled={busy || content.trim() === ""}
                onClick={addMemory}
              >
                {t("panel.roleplay.memory.add")}
              </button>
            </div>
          </section>

          <section className={css.formSection} data-testid="rp-memory-list-section">
            <div className={css.inlineRow}>
              <span className={css.subTitle}>
                {t("panel.roleplay.memory.listTitle", { n: memories.length })}
              </span>
              <button
                type="button"
                className={css.textButton}
                data-testid="rp-memory-refresh"
                disabled={busy || phase === "loading"}
                onClick={load}
              >
                {t("panel.roleplay.refresh")}
              </button>
            </div>
            {phase === "loading" && (
              <p className={css.hint} role="status" data-testid="rp-memory-loading">
                {t("panel.roleplay.loading")}
              </p>
            )}
            {phase === "error" && (
              <p className={css.hint} data-testid="rp-memory-load-failed">
                {t("panel.roleplay.memory.loadFailed")}
              </p>
            )}
            {phase === "ready" && memories.length === 0 && (
              <p className={css.hint} data-testid="rp-memory-empty">
                {t("panel.roleplay.memory.empty")}
              </p>
            )}
            {memories.length > 0 && (
              <ul className={css.plainList} data-testid="rp-memory-list">
                {memories.map((memory) => (
                  <li
                    key={memory.id}
                    className={css.listCard}
                    data-testid={`rp-memory-item-${memory.id}`}
                  >
                    <div className={css.listCardHead}>
                      <span className={css.listCardBody}>{memory.content}</span>
                      {memory.tags.map((tag) => (
                        <span key={tag} className={css.tagChip}>
                          #{tag}
                        </span>
                      ))}
                      <span className={css.metaChip}>
                        {t("panel.roleplay.memory.weightValue", { weight: memory.weight })}
                      </span>
                      {!memory.enabled && (
                        <span className={css.warnChip}>{t("panel.roleplay.memory.disabled")}</span>
                      )}
                    </div>
                    <div className={css.listCardActions}>
                      <button
                        type="button"
                        className={css.textButton}
                        data-testid={`rp-memory-toggle-${memory.id}`}
                        disabled={busy}
                        onClick={() => toggleMemory(memory)}
                      >
                        {memory.enabled
                          ? t("panel.roleplay.memory.disable")
                          : t("panel.roleplay.memory.enable")}
                      </button>
                      <button
                        type="button"
                        className={css.dangerButton}
                        data-testid={`rp-memory-delete-${memory.id}`}
                        disabled={busy}
                        onClick={() => removeMemory(memory.id)}
                      >
                        {t("panel.roleplay.delete")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

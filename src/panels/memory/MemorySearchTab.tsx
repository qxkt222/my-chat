// panels/memory/MemorySearchTab.tsx — 「检索预览」tab：查询 → 命中记忆、相似度与得分。
// 数据源：memory/search（wire 实参 {query, options:{topK?,tags?,includeDisabled?}}；见 api.ts 头注）。
// 得分口径（kernel-memory）：cosine × freshness(0.5+0.5*(1-idx/total)) × importance(weight>1?1.2:1)；sim≤0 丢弃。
import { useState, type ReactNode } from "react";
import { Button, Checkbox, Input, Tag } from "@/ui/primitives";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import { MemoryDegradeView } from "./DegradeView";
import type { MemoryT } from "./i18n";
import type { DegradeKind, MemorySearchResult } from "./types";
import css from "./memory.module.css";

export interface MemorySearchTabProps {
  kernel: KernelClient;
  t: MemoryT;
}

export function MemorySearchTab({ kernel, t }: MemorySearchTabProps): ReactNode {
  const [query, setQuery] = useState("");
  const [topK, setTopK] = useState("5");
  const [tagsText, setTagsText] = useState("");
  const [includeDisabled, setIncludeDisabled] = useState(false);
  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<MemorySearchResult | null>(null);
  const [degrade, setDegrade] = useState<DegradeKind>(null);

  const run = async (): Promise<void> => {
    setFormError(null);
    const q = query.trim();
    if (q === "") {
      setFormError(t("panel.memory.search.queryRequired"));
      return;
    }
    const topKNum = logic.parseSearchTopK(topK);
    if (topKNum === null) {
      setFormError(t("panel.memory.search.topKInvalid"));
      return;
    }
    const options = logic.buildSearchOptions({
      topK: topKNum,
      tags: logic.parseTagsInput(tagsText),
      includeDisabled,
    });
    setRunning(true);
    try {
      const res = await api.search(kernel, q, options);
      setResult(res);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null) setDegrade(dg);
      setResult(null);
      setFormError(logic.describeError(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className={css.body} data-testid="memory-search-tab">
      {degrade !== null ? (
        <MemoryDegradeView kind={degrade} t={t} testId={`memory-degrade-${degrade}`} />
      ) : null}

      <div className={css.header}>
        <h3 className={css.cardTitle}>{t("panel.memory.search.title")}</h3>
        <p className={css.hint}>{t("panel.memory.search.subtitle")}</p>
      </div>

      <div className={css.card} data-testid="memory-search-form">
        <div className={css.formGrid}>
          <div className={`${css.field} ${css.fieldWide}`}>
            <label className={css.label} htmlFor="memory-search-query">
              {t("panel.memory.search.query")}
            </label>
            <Input
              id="memory-search-query"
              data-testid="memory-search-query"
              value={query}
              placeholder={t("panel.memory.search.queryPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="memory-search-topk">
              {t("panel.memory.search.topK")}
            </label>
            <Input
              id="memory-search-topk"
              data-testid="memory-search-topk"
              inputMode="numeric"
              value={topK}
              onChange={(event) => setTopK(event.target.value)}
            />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="memory-search-tags">
              {t("panel.memory.search.tags")}
            </label>
            <Input
              id="memory-search-tags"
              data-testid="memory-search-tags"
              value={tagsText}
              placeholder={t("panel.memory.list.tagsPlaceholder")}
              onChange={(event) => setTagsText(event.target.value)}
            />
          </div>
          <div className={`${css.field} ${css.fieldWide}`}>
            <span data-testid="memory-search-include-disabled">
              <Checkbox
                checked={includeDisabled}
                onChange={setIncludeDisabled}
                label={t("panel.memory.search.includeDisabled")}
              />
            </span>
          </div>
        </div>

        <div className={css.formActions}>
          <Button
            size="sm"
            variant="primary"
            data-testid="memory-search-run"
            disabled={running}
            onClick={() => {
              void run();
            }}
          >
            {running ? t("panel.memory.search.running") : t("panel.memory.search.run")}
          </Button>
        </div>

        {formError !== null ? (
          <p className={css.formError} data-testid="memory-search-error" role="alert">
            {formError}
          </p>
        ) : null}
        <p className={css.hint} data-testid="memory-search-note">
          {t("panel.memory.search.note")}
        </p>
      </div>

      {result !== null ? (
        <section className={css.card} data-testid="memory-search-results">
          <div className={css.sectionHeader}>
            <h4 className={css.cardTitle}>
              {t("panel.memory.search.results", { n: result.results.length })}
            </h4>
            <span className={css.count} data-testid="memory-search-count">
              {result.total}
            </span>
          </div>
          {result.results.length === 0 ? (
            <p className={css.hint} data-testid="memory-search-no-hit">
              {t("panel.memory.search.noHit")}
            </p>
          ) : (
            <ul className={css.list} data-testid="memory-search-hit-list">
              {result.results.map((hit, index) => (
                <li
                  key={`${hit.id}-${index}`}
                  className={css.hit}
                  data-testid={`memory-hit-${index}`}
                >
                  <div className={css.hitHead}>
                    <span className={css.hitScore} data-testid={`memory-hit-score-${index}`}>
                      {t("panel.memory.search.score")} {logic.formatScore(hit.score)}
                    </span>
                    <span className={css.hitMeta} data-testid={`memory-hit-similarity-${index}`}>
                      {t("panel.memory.search.similarity")} {logic.formatScore(hit.similarity)}
                    </span>
                    <span className={css.hitMeta} data-testid={`memory-hit-weight-${index}`}>
                      {t("panel.memory.search.weight")} {logic.formatWeight(hit.weight)}
                    </span>
                    <span className={css.hitMeta} data-testid={`memory-hit-updated-${index}`}>
                      {t("panel.memory.search.updatedAt", {
                        time: logic.formatTime(hit.updatedAt),
                      })}
                    </span>
                  </div>
                  <p className={css.rowContent}>{hit.content}</p>
                  {hit.tags.length > 0 ? (
                    <div className={css.rowTitleLine} data-testid={`memory-hit-tags-${index}`}>
                      {hit.tags.map((tag) => (
                        <span key={tag}>
                          <Tag tone="outline">{tag}</Tag>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}

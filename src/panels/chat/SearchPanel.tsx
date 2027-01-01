// panels/chat/SearchPanel.tsx — 会话搜索面板：session/searchStream（流式 matches 批次 + done 帧）、
// 结果列表（字段标签 + 高亮片段：优先服务端 highlights，缺失时按查询词高亮）、点击结果打开会话并高亮。
import { useState, type FormEvent, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Button, Input, Tag } from "@/ui/primitives";
import { applyHighlights, highlightQuery } from "./logic";
import type { SearchHitView, SearchState } from "./types";
import type { ChatT } from "./i18n";
import css from "./chat.module.css";

export interface SearchPanelProps {
  t: ChatT;
  state: SearchState;
  onSearch: (query: string) => void;
  onOpenHit: (hit: SearchHitView) => void;
  onClose: () => void;
}

const KNOWN_FIELDS = ["title", "prompt", "response", "thinking", "tool-call", "tool-result"];

function fieldLabel(t: ChatT, field: string): string {
  return KNOWN_FIELDS.includes(field)
    ? t(`panel.chat.search.field.${field}`)
    : t("panel.chat.search.field.other");
}

function Snippet(props: { hit: SearchHitView; query: string }): ReactNode {
  const { hit, query } = props;
  const segments =
    hit.highlights.length > 0
      ? applyHighlights(hit.snippet, hit.highlights)
      : highlightQuery(hit.snippet, query);
  return (
    <span className={css.searchSnippet} data-testid="chat-search-snippet">
      {segments.map((seg, i) =>
        seg.mark ? (
          <mark key={i} className={css.mark} data-testid="chat-search-mark">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </span>
  );
}

export function SearchPanel(props: SearchPanelProps): ReactNode {
  const { t, state } = props;
  const [query, setQuery] = useState(state.query);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    props.onSearch(query);
  };

  return (
    <section
      className={css.searchPanel}
      data-testid="chat-search-panel"
      aria-label={t("panel.chat.search.title")}
    >
      <header className={css.searchHead}>
        <h3 className={css.searchTitle}>{t("panel.chat.search.title")}</h3>
        <Button
          variant="ghost"
          size="sm"
          icon={<X size={14} />}
          onClick={props.onClose}
          aria-label={t("panel.chat.header.searchClose")}
          title={t("panel.chat.header.searchClose")}
          data-testid="chat-search-close"
        />
      </header>
      <form className={css.searchForm} onSubmit={submit} role="search">
        <Input
          className={css.searchInput ?? ""}
          icon={<Search size={14} />}
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
          }}
          placeholder={t("panel.chat.search.placeholder")}
          aria-label={t("panel.chat.search.label")}
          data-testid="chat-search-input"
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={state.status === "searching"}
          data-testid="chat-search-submit"
        >
          {t("panel.chat.search.submit")}
        </Button>
      </form>

      {state.status === "searching" && (
        <p className={css.searchStatus} data-testid="chat-search-searching" role="status">
          {t("panel.chat.search.searching")}
        </p>
      )}
      {state.status === "error" && (
        <p className={css.searchError} role="alert" data-testid="chat-search-error">
          {state.error}
        </p>
      )}
      {state.status === "ready" && !state.available && (
        <p className={css.searchStatus} data-testid="chat-search-unavailable">
          {t("panel.chat.search.unavailable")}
        </p>
      )}
      {(state.status === "ready" || state.status === "searching") &&
        state.available &&
        state.hits.length === 0 &&
        state.status === "ready" && (
          <p className={css.searchStatus} data-testid="chat-search-empty">
            {t("panel.chat.search.empty")}
          </p>
        )}

      {state.hits.length > 0 && (
        <div className={css.searchResults} data-testid="chat-search-results">
          <p className={css.searchCount} data-testid="chat-search-count">
            {t("panel.chat.search.hits", { count: state.hits.length })}
          </p>
          <ul className={css.searchList}>
            {state.hits.map((hit, index) => (
              <li key={`${hit.sessionId}-${hit.field}-${index}`}>
                <button
                  type="button"
                  className={css.searchHit}
                  data-testid={`chat-search-hit-${index}`}
                  onClick={() => {
                    props.onOpenHit(hit);
                  }}
                >
                  <span className={css.searchHitHead}>
                    <span className={css.searchHitTitle}>
                      {(hit.title ?? "").trim() !== "" ? hit.title : hit.sessionId}
                    </span>
                    <Tag tone="neutral">{fieldLabel(t, hit.field)}</Tag>
                  </span>
                  <Snippet hit={hit} query={state.query} />
                </button>
              </li>
            ))}
          </ul>
          {state.hasMore && (
            <p className={css.searchStatus} data-testid="chat-search-more">
              {t("panel.chat.search.more")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

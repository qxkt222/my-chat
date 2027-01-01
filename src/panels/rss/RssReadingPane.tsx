// panels/rss/RssReadingPane.tsx — 阅读面板右栏：阅读视图（标题/来源/作者/时间/净化正文）+ 标签编辑 + 动作条
// （收藏/稍后读/已读切换/AI 摘要/翻译/存笔记/存知识库/打开原文/提取全文）+ AI 结果区 + 摘要（Digest）视图。
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { EmptyState, LoadingState, Markdown } from "@/ui/kit";
import type { PanelNavigate } from "../types";
import type { RssT } from "./i18n";
import type { RssController } from "./useRss";
import { articleHtmlOf, formatDateTime, isOpenableUrl, itemPlainText } from "./logic";
import { ArticleHtml } from "./ArticleHtml";
import { ErrorBanner } from "./ErrorBanner";
import css from "./rss.module.css";

export interface RssReadingPaneProps {
  c: RssController;
  t: RssT;
  navigate?: PanelNavigate | undefined;
}

export function RssReadingPane({ c, t, navigate }: RssReadingPaneProps): ReactNode {
  const [translateLang, setTranslateLang] = useState("zh-CN");
  const [labelInput, setLabelInput] = useState("");

  // ── 摘要（Digest）视图 ──
  if (c.selectedDigestId !== null) {
    const view =
      c.digestView !== null && c.digestView.digest.id === c.selectedDigestId ? c.digestView : null;
    return (
      <section
        className={css.readingPane}
        data-testid="rss-reading-pane"
        aria-label={t("panel.rss.reading.label")}
      >
        {view === null ? (
          <LoadingState label={t("panel.rss.digest.loading")} testId="rss-digest-loading" />
        ) : (
          <article className={css.digestView} data-testid="rss-digest-view">
            <header className={css.articleHead}>
              <h3 className={css.articleTitle} data-testid="rss-digest-title">
                {view.digest.title}
              </h3>
              <p className={css.articleMeta}>
                <span>{formatDateTime(view.digest.createdAt)}</span>
                <span data-testid="rss-digest-mode">
                  {view.aiUsed ? t("panel.rss.digest.aiUsed") : t("panel.rss.digest.deterministic")}
                </span>
                {view.aiError !== null && (
                  <span className={css.aiErrorText} data-testid="rss-digest-ai-error">
                    {view.aiError}
                  </span>
                )}
              </p>
            </header>
            <div className={css.digestBody} data-testid="rss-digest-markdown">
              <Markdown>{view.markdown}</Markdown>
            </div>
          </article>
        )}
      </section>
    );
  }

  // ── 未选中条目 ──
  if (c.selectedItemId === null) {
    return (
      <section
        className={css.readingPane}
        data-testid="rss-reading-pane"
        aria-label={t("panel.rss.reading.label")}
      >
        <EmptyState
          title={t("panel.rss.reading.empty.title")}
          description={t("panel.rss.reading.empty.desc")}
          testId="rss-reading-empty"
        />
      </section>
    );
  }

  if (c.detailStatus === "loading" && c.detailData === null) {
    return (
      <section
        className={css.readingPane}
        data-testid="rss-reading-pane"
        aria-label={t("panel.rss.reading.label")}
      >
        <LoadingState label={t("panel.rss.reading.loading")} testId="rss-detail-loading" />
      </section>
    );
  }
  if (c.detailStatus === "error") {
    return (
      <section
        className={css.readingPane}
        data-testid="rss-reading-pane"
        aria-label={t("panel.rss.reading.label")}
      >
        <ErrorBanner
          error={c.detailError}
          t={t}
          onRetry={c.retryDetail}
          testId="rss-detail-error"
        />
      </section>
    );
  }
  if (c.detailData === null) {
    return (
      <section
        className={css.readingPane}
        data-testid="rss-reading-pane"
        aria-label={t("panel.rss.reading.label")}
      >
        <LoadingState label={t("panel.rss.reading.loading")} testId="rss-detail-loading" />
      </section>
    );
  }

  const item = c.detailData.item;
  const feedTitle = c.detailData.feed?.title ?? item.feedTitle ?? "";
  const html = articleHtmlOf(item);
  const plain = itemPlainText(item);
  const openUrl = isOpenableUrl(item.url);
  const baseUrl = item.url ?? c.detailData.feed?.siteUrl ?? null;
  const showExtract = item.readabilityAt === null || !item.hasContent;
  const aiBusy = c.ai.status === "busy";

  const submitLabel = async (): Promise<void> => {
    const value = labelInput.trim();
    if (value === "") return;
    await c.addLabel(item.id, value);
    setLabelInput("");
  };

  return (
    <section
      className={css.readingPane}
      data-testid="rss-reading-pane"
      aria-label={t("panel.rss.reading.label")}
    >
      <article className={css.article} data-testid="rss-article" data-item-id={item.id}>
        <header className={css.articleHead}>
          <h3 className={css.articleTitle} data-testid="rss-article-title">
            {item.title || t("panel.rss.items.untitled")}
          </h3>
          <p className={css.articleMeta} data-testid="rss-article-meta">
            <span className={css.articleFeed} data-testid="rss-article-feed">
              {feedTitle}
            </span>
            {item.author !== null && item.author !== "" && (
              <span data-testid="rss-article-author">{item.author}</span>
            )}
            <span data-testid="rss-article-time">{formatDateTime(item.publishedAt)}</span>
          </p>
          <div className={css.labelRow} data-testid="rss-label-row">
            {item.labels.map((label) => (
              <span key={label} className={css.tagChip}>
                #{label}
                <button
                  type="button"
                  className={css.tagRemove}
                  data-testid={`rss-label-remove-${label}`}
                  aria-label={t("panel.rss.labels.remove", { label })}
                  onClick={() => {
                    void c.removeLabel(item.id, label);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
            <input
              className={css.labelInput}
              data-testid="rss-label-input"
              aria-label={t("panel.rss.labels.placeholder")}
              placeholder={t("panel.rss.labels.placeholder")}
              value={labelInput}
              onChange={(e) => setLabelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submitLabel();
                }
              }}
            />
            <button
              type="button"
              className={css.smallButton}
              data-testid="rss-label-add"
              disabled={labelInput.trim() === ""}
              onClick={() => {
                void submitLabel();
              }}
            >
              {t("panel.rss.labels.add")}
            </button>
          </div>
        </header>

        <div className={css.actionBar} role="toolbar" aria-label={t("panel.rss.actions.label")}>
          <button
            type="button"
            className={clsx(css.actionButton, item.starred && css.actionButtonOn)}
            data-testid="rss-action-star"
            aria-pressed={item.starred}
            onClick={() => {
              void c.toggleStar(item.id);
            }}
          >
            {item.starred ? "★" : "☆"} {t("panel.rss.action.star")}
          </button>
          <button
            type="button"
            className={clsx(css.actionButton, item.readLater && css.actionButtonOn)}
            data-testid="rss-action-readlater"
            aria-pressed={item.readLater}
            onClick={() => {
              void c.toggleReadLater(item.id);
            }}
          >
            {t("panel.rss.action.readLater")}
          </button>
          <button
            type="button"
            className={css.actionButton}
            data-testid="rss-action-toggle-read"
            onClick={() => {
              void c.toggleRead();
            }}
          >
            {item.read ? t("panel.rss.action.markUnread") : t("panel.rss.action.markRead")}
          </button>
          <button
            type="button"
            className={css.actionButton}
            data-testid="rss-action-summarize"
            disabled={aiBusy}
            onClick={() => {
              void c.summarize();
            }}
          >
            {t("panel.rss.action.summarize")}
          </button>
          <select
            className={css.selectInput}
            data-testid="rss-translate-lang"
            aria-label={t("panel.rss.action.translateTo")}
            value={translateLang}
            onChange={(e) => setTranslateLang(e.target.value)}
          >
            <option value="zh-CN">{t("panel.rss.lang.zh")}</option>
            <option value="en">{t("panel.rss.lang.en")}</option>
          </select>
          <button
            type="button"
            className={css.actionButton}
            data-testid="rss-action-translate"
            disabled={aiBusy}
            onClick={() => {
              void c.translate(translateLang);
            }}
          >
            {t("panel.rss.action.translate")}
          </button>
          <button
            type="button"
            className={css.actionButton}
            data-testid="rss-action-save-note"
            disabled={c.busy !== null}
            onClick={() => {
              void c.saveNote();
            }}
          >
            {t("panel.rss.action.saveNote")}
          </button>
          <button
            type="button"
            className={css.actionButton}
            data-testid="rss-action-save-kb"
            disabled={c.kbStatus !== "ready" || c.kbBusy}
            onClick={() => {
              void c.saveKb(c.kbBases.length === 0);
            }}
          >
            {c.kbBusy ? t("panel.rss.kb.saving") : t("panel.rss.action.saveKb")}
          </button>
          <button
            type="button"
            className={css.actionButton}
            data-testid="rss-action-open"
            disabled={openUrl === null}
            onClick={() => {
              void c.openOriginal(item.url);
            }}
          >
            {t("panel.rss.action.openOriginal")}
          </button>
          {showExtract && (
            <button
              type="button"
              className={css.actionButton}
              data-testid="rss-action-extract"
              disabled={c.extracting}
              onClick={() => {
                void c.extractCurrent();
              }}
            >
              {c.extracting ? t("panel.rss.action.extracting") : t("panel.rss.action.extract")}
            </button>
          )}
        </div>

        <div className={css.kbRow} data-testid="rss-kb-row">
          {c.kbStatus === "loading" && (
            <span className={css.kbHint} data-testid="rss-kb-loading">
              {t("panel.rss.kb.loading")}
            </span>
          )}
          {c.kbStatus === "error" && (
            <ErrorBanner
              error={c.kbError}
              t={t}
              navigate={navigate}
              onRetry={c.retryKb}
              testId="rss-kb-error"
            />
          )}
          {c.kbStatus === "ready" &&
            (c.kbBases.length > 0 ? (
              <label className={css.kbField}>
                <span>{t("panel.rss.kb.selectLabel")}</span>
                <select
                  className={css.selectInput}
                  data-testid="rss-kb-select"
                  value={c.kbId}
                  onChange={(e) => c.setKbId(e.target.value)}
                >
                  {c.kbBases.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span className={css.kbHint} data-testid="rss-kb-empty">
                {t("panel.rss.kb.emptyHint")}
              </span>
            ))}
        </div>

        {c.ai.status === "busy" && (
          <p className={css.aiBusy} role="status" data-testid="rss-ai-busy">
            {c.ai.kind === "translation"
              ? t("panel.rss.ai.translating")
              : t("panel.rss.ai.summarizing")}
          </p>
        )}
        {c.ai.status === "error" && (
          <ErrorBanner error={c.ai.error} t={t} navigate={navigate} testId="rss-ai-error" />
        )}
        {c.ai.status === "ready" && (
          <div className={css.aiResult} data-testid="rss-ai-result" data-kind={c.ai.kind ?? ""}>
            <p className={css.aiResultTitle}>
              {c.ai.kind === "translation"
                ? t("panel.rss.ai.translationTitle", { lang: c.ai.targetLang ?? "" })
                : t("panel.rss.ai.summaryTitle")}
            </p>
            <div
              data-testid={c.ai.kind === "translation" ? "rss-ai-translation" : "rss-ai-summary"}
            >
              <Markdown>{c.ai.text}</Markdown>
            </div>
          </div>
        )}

        <ArticleHtml
          html={html}
          plainText={plain}
          baseUrl={baseUrl}
          onOpenExternal={(url) => {
            void c.openOriginal(url);
          }}
          testId="rss-article-html"
        />
      </article>
    </section>
  );
}

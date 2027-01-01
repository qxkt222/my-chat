// panels/rss/ArticleHtml.tsx — 阅读视图正文：不可信 HTML 经 sanitize.ts 重建为白名单 React 元素；无 HTML 时回退纯文本段落。
import { useMemo, type ReactNode } from "react";
import { sanitizeHtmlToReact, textToParagraphs } from "./sanitize";
import css from "./rss.module.css";

export interface ArticleHtmlProps {
  html: string;
  plainText?: string;
  baseUrl?: string | null;
  onOpenExternal?: (url: string) => void;
  testId?: string;
}

export function ArticleHtml(props: ArticleHtmlProps): ReactNode {
  const {
    html,
    plainText = "",
    baseUrl = null,
    onOpenExternal,
    testId = "rss-article-html",
  } = props;
  const nodes = useMemo(
    () => sanitizeHtmlToReact(html, { baseUrl, onOpenExternal }),
    [html, baseUrl, onOpenExternal]
  );
  if (nodes.length === 0) {
    const paragraphs = textToParagraphs(plainText);
    return (
      <div className={css.articleBody} data-testid={testId} data-mode="text">
        {paragraphs.length === 0 ? (
          <p className={css.articleEmpty}>—</p>
        ) : (
          paragraphs.map((p, i) => (
            <p key={i} className={css.articleParagraph}>
              {p}
            </p>
          ))
        )}
      </div>
    );
  }
  return (
    <div className={css.articleBody} data-testid={testId} data-mode="html">
      {nodes}
    </div>
  );
}

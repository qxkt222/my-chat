// ui/kit/Markdown.tsx — Markdown 渲染封装（react-markdown + remark-gfm + rehype-highlight，沿用 0.5.0 依赖栈）。
// W7-A 安全策略（按 DSH MarkdownText 规则）：
//   · URL 白名单：http(s) / mailto / # / 站内相对 / mcmedia: / asset: / data:image/*，其余（javascript:、vbscript:、file: 等）拒绝；
//   · 链接：外链（http/https/mailto）一律 target=_blank + rel="noopener noreferrer"，不在本窗口导航（CSP 下由系统浏览器打开）；
//   · 图片：仅 http(s) / mcmedia: / asset: / data:image/*，其余降级为纯文本 alt；
//   · react-markdown 默认跳过原始 HTML（不启用 rehype-raw）。

import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import clsx from "clsx";
import css from "./kit.module.css";

export interface MarkdownProps {
  children: string;
  className?: string;
  /** 链接点击拦截（如经宿主 opener 打开）；返回 true 表示已处理（阻止默认）。 */
  onLinkClick?: (href: string) => boolean | void;
}

const SAFE_URL = /^(https?:|mailto:|#|\/|\.\/|\.\.\/|mcmedia:|asset:|data:image\/)/i;
const SAFE_IMAGE = /^(https?:|mcmedia:|asset:|data:image\/)/i;
const EXTERNAL = /^(https?:|mailto:)/i;

/** 允许的 URL（非法返回空串）。 */
export function safeMarkdownUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") return "";
  return SAFE_URL.test(trimmed) ? trimmed : "";
}

/** 允许的图片 URL（非法返回空串）。 */
export function safeMarkdownImageUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") return "";
  return SAFE_IMAGE.test(trimmed) ? trimmed : "";
}

function buildComponents(onLinkClick?: (href: string) => boolean | void): Components {
  return {
    a({ href, children, ...rest }) {
      const safe = safeMarkdownUrl(href ?? "");
      if (safe === "") return <span>{children}</span>;
      const external = EXTERNAL.test(safe);
      return (
        <a
          href={safe}
          {...rest}
          {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          onClick={(event) => {
            if (onLinkClick !== undefined && onLinkClick(safe) === true) event.preventDefault();
          }}
        >
          {children}
        </a>
      );
    },
    img({ src, alt, ...rest }) {
      const raw = typeof src === "string" ? src : "";
      const safe = safeMarkdownImageUrl(raw);
      if (safe === "") return <span className={css.markdownBlockedImage}>{alt ?? ""}</span>;
      return <img src={safe} alt={alt ?? ""} loading="lazy" {...rest} />;
    },
  };
}

export function Markdown({ children, className, onLinkClick }: MarkdownProps): ReactNode {
  const components = buildComponents(onLinkClick);
  return (
    <div className={clsx("markdown-content", css.markdown, className)} data-testid="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        urlTransform={(url) => safeMarkdownUrl(url)}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

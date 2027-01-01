// @vitest-environment jsdom
// src/panels/rss/sanitize.test.ts — 阅读视图 HTML 净化单测（W9-A）：恶意 script/iframe/事件属性/javascript: 链接被剥除，
// 白名单内容与安全链接/图片保留；URL scheme 混淆一律拒绝。

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";
import { safeUrl, sanitizeHtmlToReact, textToParagraphs } from "./sanitize";
import { ArticleHtml } from "./ArticleHtml";

function Harness({ html, onOpen }: { html: string; onOpen?: (url: string) => void }): ReactNode {
  return (
    <ArticleHtml
      html={html}
      baseUrl="https://example.com/posts/1"
      {...(onOpen !== undefined ? { onOpenExternal: onOpen } : {})}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe("rss sanitize · safeUrl", () => {
  it("放行 http / https；相对路径按 baseUrl 解析；无 baseUrl 时拒绝相对地址", () => {
    expect(safeUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(safeUrl(" http://example.com/a ")).toBe("http://example.com/a");
    expect(safeUrl("/img/pic.png", { baseUrl: "https://example.com/posts/1" })).toBe(
      "https://example.com/img/pic.png"
    );
    expect(safeUrl("/img/pic.png")).toBeNull();
  });

  it("拒绝 javascript: / vbscript: / file: / data:text/html，含控制字符与大小写混淆", () => {
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeUrl("java\tscript:alert(1)")).toBeNull();
    expect(safeUrl("java\nscript:alert(1)")).toBeNull();
    expect(safeUrl(" \u0000javascript:alert(1)")).toBeNull();
    expect(safeUrl("vbscript:msgbox(1)")).toBeNull();
    expect(safeUrl("file:///C:/Windows/win.ini")).toBeNull();
    expect(safeUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(safeUrl("data:image/svg+xml;base64,PHN2Zz4=", { allowDataImage: true })).toBeNull();
  });

  it("mailto 仅链接放行；data:image 仅 png/jpeg/gif/webp base64 图片放行", () => {
    expect(safeUrl("mailto:a@example.com")).toBeNull();
    expect(safeUrl("mailto:a@example.com", { allowMailto: true })).toBe("mailto:a@example.com");
    const png = "data:image/png;base64,iVBORw0KGgo=";
    expect(safeUrl(png, { allowDataImage: true })).toBe(png);
    expect(safeUrl(png)).toBeNull();
  });
});

describe("rss sanitize · 恶意 HTML 渲染", () => {
  it("<script> / <iframe> / <style> / <svg onload> 等连同内容被丢弃，正文保留", () => {
    const html = [
      "<p>正文第一段 <strong>重点</strong></p>",
      "<script>window.__xss = 1; alert('x')</script>",
      '<iframe src="https://evil.example/frame">frame fallback</iframe>',
      "<style>body{display:none}</style>",
      '<svg onload="alert(1)"><circle /></svg>',
      '<object data="x"></object><embed src="y">',
      '<form action="https://evil"><input name="q"><button>go</button></form>',
      "<p>第二段</p>",
    ].join("");
    const { container } = render(<Harness html={html} />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector("object")).toBeNull();
    expect(container.querySelector("embed")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    expect(container.innerHTML).not.toContain("__xss");
    expect(container.innerHTML).not.toContain("alert(");
    expect(container.innerHTML).not.toContain("frame fallback");
    expect(screen.getByText("正文第一段").tagName).toBe("P");
    expect(screen.getByText("重点").tagName).toBe("STRONG");
    expect(screen.getByText("第二段")).toBeTruthy();
    expect((window as unknown as { __xss?: unknown }).__xss).toBeUndefined();
  });

  it("事件属性（onerror/onclick/onload）、style、class、id 一律剥离；安全 img 懒加载", () => {
    const html =
      '<p onclick="alert(1)" style="color:red" class="evil" id="x">段落</p>' +
      '<img src="https://example.com/pic.png" onerror="alert(1)" alt="图" width="640">' +
      '<img src="/rel.png" onerror="alert(2)" alt="相对图">';
    const { container } = render(<Harness html={html} />);
    const p = screen.getByText("段落");
    expect(p.getAttribute("onclick")).toBeNull();
    expect(p.getAttribute("style")).toBeNull();
    expect(p.getAttribute("class")).toBeNull();
    expect(p.getAttribute("id")).toBeNull();
    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.getAttribute("src")).toBe("https://example.com/pic.png");
    expect(imgs[0]?.getAttribute("onerror")).toBeNull();
    expect(imgs[0]?.getAttribute("loading")).toBe("lazy");
    expect(imgs[0]?.getAttribute("alt")).toBe("图");
    // 相对图片按 baseUrl 解析
    expect(imgs[1]?.getAttribute("src")).toBe("https://example.com/rel.png");
    expect(container.innerHTML).not.toContain("alert(");
  });

  it("javascript: 链接降级为纯文本；危险 img src 整张丢弃；安全链接加 rel/target 且外链走回调", () => {
    const onOpen = vi.fn();
    const html = [
      '<p><a href="javascript:alert(1)">点我</a></p>',
      '<p><a href="&#106;avascript:alert(2)">实体混淆</a></p>',
      '<p><a href="https://example.com/ok" onclick="alert(3)">安全链接</a></p>',
      '<p><a href="mailto:hi@example.com">写信</a></p>',
      '<img src="javascript:alert(4)" alt="坏图">',
      '<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="坏svg">',
    ].join("");
    const { container } = render(<Harness html={html} onOpen={onOpen} />);
    // 危险链接不产生 <a>
    expect(screen.getByText("点我").tagName).toBe("SPAN");
    expect(screen.getByText("实体混淆").tagName).toBe("SPAN");
    expect(screen.queryByText("坏图")).toBeNull();
    const anchors = container.querySelectorAll("a");
    // 只剩安全 https 与 mailto 两条链接
    expect(anchors).toHaveLength(2);
    expect(anchors[0]?.getAttribute("href")).toBe("https://example.com/ok");
    expect(anchors[0]?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(anchors[0]?.getAttribute("target")).toBe("_blank");
    expect(anchors[0]?.getAttribute("onclick")).toBeNull();
    expect(anchors[1]?.getAttribute("href")).toBe("mailto:hi@example.com");
    // 点击被拦截并交给 onOpenExternal（不导航）
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    anchors[0]?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onOpen).toHaveBeenCalledWith("https://example.com/ok");
    expect(container.innerHTML).not.toContain("javascript:");
  });

  it("未知元素去壳保留子节点；危险元素内容整段丢弃；表格 colspan 只保留数字", () => {
    const html =
      "<custom-tag><p>壳里的文字</p></custom-tag>" +
      "<template><p>模板内容</p></template>" +
      '<table><tr><td colspan="2" onclick="x">单元格</td></tr></table>';
    const { container } = render(<Harness html={html} />);
    expect(screen.getByText("壳里的文字")).toBeTruthy();
    expect(screen.queryByText("模板内容")).toBeNull();
    const td = screen.getByText("单元格");
    expect(td.getAttribute("colspan")).toBe("2");
    expect(td.getAttribute("onclick")).toBeNull();
    expect(container.querySelector("custom-tag")).toBeNull();
  });

  it("空 HTML → 回退纯文本段落；sanitizeHtmlToReact 直接调用返回节点数组", () => {
    expect(textToParagraphs("第一段\n\n第二段\n\n\n第三段")).toEqual([
      "第一段",
      "第二段",
      "第三段",
    ]);
    const { container } = render(
      <ArticleHtml html="" plainText={"第一段纯文本\n\n第二段 <b>不是标签</b>"} />
    );
    const body = screen.getByTestId("rss-article-html");
    expect(body.getAttribute("data-mode")).toBe("text");
    expect(container.textContent).toContain("第一段纯文本");
    expect(body.querySelector("b")).toBeNull(); // 纯文本不解析标签
    expect(sanitizeHtmlToReact("<p>a</p><p>b</p>")).toHaveLength(2);
    expect(sanitizeHtmlToReact("")).toEqual([]);
  });

  it("fireEvent 点击安全链接同样触发 onOpenExternal", () => {
    const onOpen = vi.fn();
    render(<Harness html={'<p><a href="https://example.com/x">链接</a></p>'} onOpen={onOpen} />);
    fireEvent.click(screen.getByText("链接"));
    expect(onOpen).toHaveBeenCalledWith("https://example.com/x");
  });
});

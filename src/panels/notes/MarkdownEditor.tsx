// panels/notes/MarkdownEditor.tsx — CodeMirror 6 Markdown 编辑器（W9-A）。
// · 真实窗口：CodeMirror 6（@codemirror/lang-markdown + history + lineWrapping + Mod-s 保存 + 选区上报 + 跳转）。
// · 降级：无 ResizeObserver / jsdom 测试环境或 EditorView 构造失败时退回 <textarea>（同一 value/onChange 契约），
//   保证面板单测与低配环境都能编辑（与 @/ui/kit VirtualList 的 jsdom 实测同因：布局 API 缺失）。
// 样式全部走 notes.module.css 的 token（:global(.cm-*) 选择器；TS 内无字面颜色/字号）。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { EditorState } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import css from "./notes.module.css";

export interface EditorJump {
  /** 1-based 行号。 */
  line: number;
  nonce: number;
}

export interface EditorSelection {
  start: number;
  end: number;
  line: number;
  col: number;
}

export interface SelectionRequest {
  start: number;
  end: number;
  nonce: number;
}

export interface MarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  onSave?: (() => void) | undefined;
  onSelection?: ((sel: EditorSelection) => void) | undefined;
  placeholder?: string | undefined;
  ariaLabel?: string | undefined;
  testId?: string | undefined;
  jump?: EditorJump | null | undefined;
  selectionRequest?: SelectionRequest | null | undefined;
}

/** 是否应退回 textarea：jsdom 测试环境或缺少 ResizeObserver 的宿主。 */
export function shouldUseFallbackEditor(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return true;
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/jsdom/i.test(ua)) return true;
  const w = window as unknown as { ResizeObserver?: unknown };
  return typeof w.ResizeObserver !== "function";
}

function lineStartOffset(text: string, line: number): number {
  const lines = text.split("\n");
  const target = Math.max(1, Math.min(line, Math.max(1, lines.length)));
  let offset = 0;
  for (let i = 0; i < target - 1; i += 1) offset += (lines[i] ?? "").length + 1;
  return offset;
}

function selectionInfo(text: string, start: number, end: number): EditorSelection {
  const before = text.slice(0, start);
  const lines = before.split("\n");
  return {
    start,
    end,
    line: lines.length,
    col: (lines[lines.length - 1] ?? "").length + 1,
  };
}

interface FallbackProps {
  value: string;
  onChange: (next: string) => void;
  onSave?: (() => void) | undefined;
  onSelection?: ((sel: EditorSelection) => void) | undefined;
  placeholder?: string | undefined;
  ariaLabel?: string | undefined;
  testId?: string | undefined;
  jump?: EditorJump | null | undefined;
  selectionRequest?: SelectionRequest | null | undefined;
}

function FallbackTextarea(props: FallbackProps): ReactNode {
  const {
    value,
    onChange,
    onSave,
    onSelection,
    placeholder,
    ariaLabel,
    testId,
    jump,
    selectionRequest,
  } = props;
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (el === null || jump === null || jump === undefined) return;
    const offset = lineStartOffset(el.value, jump.line);
    try {
      el.focus();
      el.setSelectionRange(offset, offset);
      el.scrollTop = Math.max(0, (jump.line - 3) * 24);
      onSelection?.(selectionInfo(el.value, offset, offset));
    } catch {
      /* 某些环境不支持 setSelectionRange：忽略 */
    }
    // 仅在跳转请求变化时触发（onSelection 引用变化不重放跳转）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  useEffect(() => {
    const el = ref.current;
    if (el === null || selectionRequest === null || selectionRequest === undefined) return;
    try {
      el.focus();
      el.setSelectionRange(selectionRequest.start, selectionRequest.end);
    } catch {
      /* 忽略 */
    }
  }, [selectionRequest]);

  return (
    <textarea
      ref={ref}
      className={css.editorTextarea}
      data-testid={testId ?? "notes-editor"}
      data-editor-kind="textarea"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      spellCheck={false}
      onChange={(e) => {
        const next = e.target.value;
        onChange(next);
        const start = e.target.selectionStart;
        const end = e.target.selectionEnd;
        onSelection?.(selectionInfo(next, start, end));
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          onSave?.();
        }
      }}
      onSelect={(e) => {
        const ta = e.currentTarget;
        onSelection?.(selectionInfo(ta.value, ta.selectionStart, ta.selectionEnd));
      }}
    />
  );
}

function CodeMirrorEditor(props: MarkdownEditorProps): ReactNode {
  const {
    value,
    onChange,
    onSave,
    onSelection,
    placeholder,
    ariaLabel,
    testId,
    jump,
    selectionRequest,
  } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const syncingRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onSelectionRef = useRef(onSelection);
  const placeholderRef = useRef(placeholder);
  const ariaLabelRef = useRef(ariaLabel);
  const [failed, setFailed] = useState(false);

  // 回调镜像在提交后（passive effect，早于下方挂载 effect 注册）刷新；CodeMirror 的事件来自用户后续输入。
  useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
    onSelectionRef.current = onSelection;
    placeholderRef.current = placeholder;
    ariaLabelRef.current = ariaLabel;
  });

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || failed) return;
    let view: EditorView | null = null;
    try {
      const state = EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.lineWrapping,
          cmPlaceholder(placeholderRef.current ?? ""),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                onSaveRef.current?.();
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !syncingRef.current) {
              onChangeRef.current(update.state.doc.toString());
            }
            if (update.docChanged || update.selectionSet) {
              const main = update.state.selection.main;
              const start = Math.min(main.head, main.anchor);
              const end = Math.max(main.head, main.anchor);
              const line = update.state.doc.lineAt(main.head);
              onSelectionRef.current?.({
                start,
                end,
                line: line.number,
                col: main.head - line.from + 1,
              });
            }
          }),
          EditorView.contentAttributes.of({
            "aria-label": ariaLabelRef.current ?? "",
            spellcheck: "false",
          }),
        ],
      });
      view = new EditorView({ state, parent: host });
      viewRef.current = view;
    } catch {
      viewRef.current = null;
      // 延到微任务再切降级视图（避免在 effect 体内同步 setState）。
      queueMicrotask(() => setFailed(true));
    }
    return () => {
      viewRef.current = null;
      try {
        view?.destroy();
      } catch {
        /* destroy 失败不影响卸载 */
      }
    };
    // 仅在降级状态变化时重建（初始文档取首次提交时的 value；后续外部变化由下方同步 effect 处理）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failed]);

  // 外部 value 变化（切换笔记 / 保存回填 / 恢复修订）→ 同步进编辑器（不回调 onChange）。
  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    syncingRef.current = true;
    try {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    } finally {
      syncingRef.current = false;
    }
  }, [value]);

  // 大纲跳转。
  useEffect(() => {
    const view = viewRef.current;
    if (view === null || jump === null || jump === undefined) return;
    const total = view.state.doc.lines;
    const lineNo = Math.max(1, Math.min(jump.line, total));
    const line = view.state.doc.line(lineNo);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: "start" }),
    });
    view.focus();
  }, [jump]);

  // 工具栏命令后的选区回填。
  useEffect(() => {
    const view = viewRef.current;
    if (view === null || selectionRequest === null || selectionRequest === undefined) return;
    const len = view.state.doc.length;
    const start = Math.max(0, Math.min(selectionRequest.start, len));
    const end = Math.max(start, Math.min(selectionRequest.end, len));
    view.dispatch({ selection: { anchor: start, head: end } });
    view.focus();
  }, [selectionRequest]);

  if (failed) {
    return (
      <FallbackTextarea
        value={value}
        onChange={onChange}
        onSave={onSave}
        onSelection={onSelection}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        testId={testId}
        jump={jump}
        selectionRequest={selectionRequest}
      />
    );
  }
  return (
    <div
      ref={hostRef}
      className={css.editorHost}
      data-testid={testId ?? "notes-editor"}
      data-editor-kind="codemirror"
    />
  );
}

/** Markdown 编辑器：CodeMirror 6 优先，无布局 API 的环境退回 textarea。 */
export function MarkdownEditor(props: MarkdownEditorProps): ReactNode {
  const [fallback] = useState<boolean>(() => shouldUseFallbackEditor());
  if (fallback) return <FallbackTextarea {...props} />;
  return <CodeMirrorEditor {...props} />;
}

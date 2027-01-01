// panels/code/EditorHost.tsx — CodeMirror 6 薄封装（动态 import；懒加载分包）。
// 只负责挂载 EditorView、语言扩展与 Ctrl+S 保存；文本状态由调用方持有（受控 value + onChange）。
// 动态 import 失败时退回原生 textarea（仍可编辑/保存）。测试可 mock 本模块（见 CodePanel.test.tsx）。

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Extension } from "@codemirror/state";
import type { KeyBinding } from "@codemirror/view";
import type { CodeLanguage } from "./types";
import css from "./code.module.css";

export interface CodeEditorProps {
  value: string;
  language: CodeLanguage;
  readOnly?: boolean;
  ariaLabel?: string;
  testId?: string;
  onChange: (value: string) => void;
  onSave?: () => void;
}

async function loadLanguage(language: CodeLanguage): Promise<Extension | null> {
  switch (language) {
    case "js": {
      const { javascript } = await import("@codemirror/lang-javascript");
      return javascript();
    }
    case "jsx": {
      const { javascript } = await import("@codemirror/lang-javascript");
      return javascript({ jsx: true });
    }
    case "ts": {
      const { javascript } = await import("@codemirror/lang-javascript");
      return javascript({ typescript: true });
    }
    case "tsx": {
      const { javascript } = await import("@codemirror/lang-javascript");
      return javascript({ jsx: true, typescript: true });
    }
    case "json": {
      const { json } = await import("@codemirror/lang-json");
      return json();
    }
    case "css": {
      const { css: cmCss } = await import("@codemirror/lang-css");
      return cmCss();
    }
    case "html": {
      const { html } = await import("@codemirror/lang-html");
      return html();
    }
    case "markdown": {
      const { markdown } = await import("@codemirror/lang-markdown");
      return markdown();
    }
    case "python": {
      const { python } = await import("@codemirror/lang-python");
      return python();
    }
    default:
      return null;
  }
}

export function CodeEditor(props: CodeEditorProps): ReactNode {
  const { value, language, readOnly = false, ariaLabel, testId, onChange, onSave } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<import("@codemirror/view").EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const valueRef = useRef(value);
  const [failed, setFailed] = useState(false);

  // 回调/初值 ref 在提交后同步（react-hooks/refs 禁止渲染期写 ref）；动态 import 在微任务之后才读这些 ref，
  // 因此创建视图时读到的是本次提交的最新值。
  useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
    valueRef.current = value;
  });

  useEffect(() => {
    let cancelled = false;
    let view: import("@codemirror/view").EditorView | null = null;
    void (async () => {
      try {
        const [viewMod, stateMod, cmdMod, langMod, searchMod] = await Promise.all([
          import("@codemirror/view"),
          import("@codemirror/state"),
          import("@codemirror/commands"),
          import("@codemirror/language"),
          import("@codemirror/search"),
        ]);
        if (cancelled) return;
        const host = hostRef.current;
        if (host === null) return;
        const languageExt = await loadLanguage(language);
        if (cancelled) return;
        const {
          EditorView,
          keymap,
          lineNumbers,
          highlightActiveLine,
          highlightActiveLineGutter,
          drawSelection,
          dropCursor,
          highlightSpecialChars,
        } = viewMod;
        const { EditorState } = stateMod;
        const { defaultKeymap, history, historyKeymap, indentWithTab } = cmdMod;
        const {
          syntaxHighlighting,
          defaultHighlightStyle,
          indentOnInput,
          bracketMatching,
          foldGutter,
          foldKeymap,
        } = langMod;
        const { searchKeymap, highlightSelectionMatches } = searchMod;
        const saveBinding: KeyBinding = {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            onSaveRef.current?.();
            return true;
          },
        };
        const extensions: Extension[] = [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          bracketMatching(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          highlightActiveLine(),
          highlightSelectionMatches(),
          keymap.of([
            saveBinding,
            ...defaultKeymap,
            ...historyKeymap,
            ...foldKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.editable.of(!readOnly),
          EditorState.readOnly.of(readOnly),
          ...(languageExt === null ? [] : [languageExt]),
        ];
        const state = EditorState.create({ doc: valueRef.current, extensions });
        view = new EditorView({ state, parent: host });
        viewRef.current = view;
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      view?.destroy();
      if (viewRef.current === view) viewRef.current = null;
    };
  }, [language, readOnly]);

  // 外部值变化（重新加载 / 父组件替换文档）→ 同步进已建视图；与当前文档相同则不动（避免打断输入）。
  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  const fallbackKeyDown = (e: import("react").KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      onSave?.();
    }
  };

  return (
    <div className={css.editorWrap} data-testid={testId ?? "code-editor"} data-language={language}>
      <div
        ref={hostRef}
        className={css.editorHost}
        data-testid="code-editor-host"
        aria-label={ariaLabel}
        hidden={failed}
      />
      {failed && (
        <textarea
          className={css.editorFallback}
          value={value}
          readOnly={readOnly}
          aria-label={ariaLabel}
          data-testid="code-editor-fallback"
          spellCheck={false}
          onChange={(e) => {
            onChange(e.currentTarget.value);
          }}
          onKeyDown={fallbackKeyDown}
        />
      )}
    </div>
  );
}

// ui/kit/JsonTree.tsx — JSON 树（工具参数/结果/域记录查看；03 §2.4）。可折叠、类型着色（--dsw-alias-json-tree-* token）。
// 无第三方依赖；纯展示组件（label 化，默认文案取 i18n）。

import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { useT } from "@/lib/i18n";
import css from "./kit.module.css";

export type JsonTreeValue = unknown;

export interface JsonTreeProps {
  data: JsonTreeValue;
  /** 根节点名（可选；省略时根节点不带键名）。 */
  name?: string;
  /** 默认展开深度（0 = 只显示根一行；根对象/数组在 depth < defaultExpandDepth 时展开）。 */
  defaultExpandDepth?: number;
  /** 最深展开层（超过即折叠，不渲染子节点）。 */
  maxDepth?: number;
  /** 显示「复制 JSON」按钮。 */
  copyable?: boolean;
  className?: string;
  testId?: string;
}

type Kind = "object" | "array" | "string" | "number" | "boolean" | "null" | "undefined";

function kindOf(value: unknown): Kind {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "object":
      return "object";
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "undefined";
  }
}

function summarize(kind: Kind, value: unknown): string {
  if (kind === "array") return `Array(${(value as unknown[]).length})`;
  if (kind === "object") return `Object{${Object.keys(value as Record<string, unknown>).length}}`;
  return "";
}

function Leaf({ kind, value }: { kind: Kind; value: unknown }): ReactNode {
  if (kind === "string") {
    return <span className={css.jsonString}>{JSON.stringify(value)}</span>;
  }
  if (kind === "number") return <span className={css.jsonNumber}>{String(value)}</span>;
  if (kind === "boolean") return <span className={css.jsonBoolean}>{String(value)}</span>;
  if (kind === "null") return <span className={css.jsonNull}>null</span>;
  return <span className={css.jsonNull}>undefined</span>;
}

interface NodeProps {
  name?: string | undefined;
  value: unknown;
  depth: number;
  defaultExpandDepth: number;
  maxDepth: number;
}

function JsonNode({ name, value, depth, defaultExpandDepth, maxDepth }: NodeProps): ReactNode {
  const t = useT();
  const kind = kindOf(value);
  const container = kind === "object" || kind === "array";
  const [open, setOpen] = useState<boolean>(depth < defaultExpandDepth && depth < maxDepth);
  const keyPart =
    name === undefined ? null : (
      <>
        <span className={css.jsonKey}>{JSON.stringify(name)}</span>
        <span className={css.jsonPunctuation}>: </span>
      </>
    );

  if (!container) {
    return (
      <div className={css.jsonRow} data-kind={kind}>
        {keyPart}
        <Leaf kind={kind} value={value} />
      </div>
    );
  }

  const entries: [string, unknown][] =
    kind === "array"
      ? (value as unknown[]).map((v, i) => [String(i), v])
      : Object.entries(value as Record<string, unknown>);
  const openBracket = kind === "array" ? "[" : "{";
  const closeBracket = kind === "array" ? "]" : "}";

  return (
    <div className={css.jsonNode} data-kind={kind}>
      <div className={css.jsonRow}>
        <button
          type="button"
          className={css.jsonToggle}
          aria-expanded={open}
          aria-label={open ? t("kit.json.collapse") : t("kit.json.expand")}
          data-testid="json-toggle"
          onClick={() => {
            setOpen((v) => !v);
          }}
        >
          {open ? "▾" : "▸"}
        </button>
        {keyPart}
        <span className={css.jsonPunctuation}>{openBracket}</span>
        {!open && (
          <>
            <span className={css.jsonSummary}>{summarize(kind, value)}</span>
            <span className={css.jsonPunctuation}>{closeBracket}</span>
          </>
        )}
      </div>
      {open && (
        <>
          <div className={css.jsonChildren} data-testid="json-children">
            {entries.map(([k, v]) => (
              <JsonNode
                key={k}
                name={kind === "array" ? undefined : k}
                value={v}
                depth={depth + 1}
                defaultExpandDepth={defaultExpandDepth}
                maxDepth={maxDepth}
              />
            ))}
            {entries.length === 0 && <div className={css.jsonSummary}>—</div>}
          </div>
          <div className={css.jsonRow}>
            <span className={css.jsonPunctuation}>{closeBracket}</span>
          </div>
        </>
      )}
    </div>
  );
}

export function JsonTree(props: JsonTreeProps): ReactNode {
  const t = useT();
  const {
    data,
    name,
    defaultExpandDepth = 2,
    maxDepth = 12,
    copyable = false,
    className,
    testId,
  } = props;
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    let text: string;
    try {
      text = JSON.stringify(data, null, 2) ?? "null";
    } catch {
      text = String(data);
    }
    const clip = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clip !== undefined && typeof clip.writeText === "function") {
      void clip.writeText(text).then(() => {
        setCopied(true);
      });
    }
  };
  return (
    <div className={clsx(css.jsonTree, className)} data-testid={testId ?? "json-tree"}>
      {copyable && (
        <button type="button" className={css.jsonCopy} onClick={copy} data-testid="json-copy">
          {copied ? t("kit.json.copied") : t("kit.json.copy")}
        </button>
      )}
      <JsonNode
        name={name}
        value={data}
        depth={0}
        defaultExpandDepth={defaultExpandDepth}
        maxDepth={maxDepth}
      />
    </div>
  );
}

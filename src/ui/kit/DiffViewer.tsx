// ui/kit/DiffViewer.tsx — 统一 diff 视图（新增/删除/上下文行 + 增删统计；token: --dsw-alias-code-diff-* / file-diff-*）。
// 输入：patch（统一 diff 文本）或 before/after 两段文本（行级 LCS，见 ./lineDiff）。

import { useMemo, type ReactNode } from "react";
import clsx from "clsx";
import { useT } from "@/lib/i18n";
import { buildDiff, type DiffLine } from "./lineDiff";
import css from "./kit.module.css";

export interface DiffViewerProps {
  /** 统一 diff 文本（优先）。 */
  patch?: string;
  /** 修改前全文（与 after 搭配）。 */
  before?: string;
  /** 修改后全文（与 before 搭配）。 */
  after?: string;
  filename?: string;
  className?: string;
  testId?: string;
}

function Marker({ type }: { type: DiffLine["type"] }): ReactNode {
  const glyph = type === "add" ? "+" : type === "remove" ? "-" : " ";
  return (
    <span className={css.diffMarker} aria-hidden="true">
      {glyph}
    </span>
  );
}

export function DiffViewer(props: DiffViewerProps): ReactNode {
  const t = useT();
  const { patch, before, after, filename, className, testId } = props;
  const result = useMemo(
    () =>
      buildDiff({
        ...(patch === undefined ? {} : { patch }),
        ...(before === undefined ? {} : { before }),
        ...(after === undefined ? {} : { after }),
      }),
    [patch, before, after]
  );

  return (
    <div
      className={clsx(css.diffViewer, className)}
      data-testid={testId ?? "diff-viewer"}
      data-added={result.stats.added}
      data-removed={result.stats.removed}
    >
      <div className={css.diffHeader}>
        {filename !== undefined && <span className={css.diffFilename}>{filename}</span>}
        <span className={css.diffStat} data-kind="add">
          +{result.stats.added} {t("kit.diff.added")}
        </span>
        <span className={css.diffStat} data-kind="remove">
          -{result.stats.removed} {t("kit.diff.removed")}
        </span>
      </div>
      {result.lines.length === 0 ? (
        <p className={css.diffEmpty} data-testid="diff-empty">
          {t("kit.diff.empty")}
        </p>
      ) : (
        <div className={css.diffBody} role="table" aria-label={filename ?? "diff"}>
          {result.lines.map((line, index) => (
            <div
              key={index}
              className={css.diffLine}
              data-type={line.type}
              role="row"
              data-testid="diff-line"
            >
              <span className={css.diffNo} aria-hidden="true">
                {line.oldNo ?? ""}
              </span>
              <span className={css.diffNo} aria-hidden="true">
                {line.newNo ?? ""}
              </span>
              <Marker type={line.type} />
              <code className={css.diffText}>{line.text === "" ? " " : line.text}</code>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

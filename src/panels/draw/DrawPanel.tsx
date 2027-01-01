// panels/draw/DrawPanel.tsx — 绘图面板根组件（W7-D）：
// 三态（加载 / 就绪 / 错误+重试）+ 内核降级占位（不崩）+ 表单侧栏 + 结果区 + 历史区。

import type { ReactNode } from "react";
import type { PanelProps } from "../types";
import { DrawForm } from "./DrawForm";
import { DrawHistory } from "./DrawHistory";
import { DrawResult } from "./DrawResult";
import { useDraw } from "./useDraw";
import css from "./draw.module.css";

export function DrawPanel(props: PanelProps): ReactNode {
  const c = useDraw(props);

  return (
    <section
      className={css.root}
      data-testid="panel-draw"
      data-panel-id="draw"
      data-kernel-state={c.kernelState}
    >
      <header className={css.header}>
        <div className={css.headerTitles}>
          <h1 className={css.title}>{c.t("panels.draw.title")}</h1>
          <span className={css.subtitle}>{c.t("panels.draw.subtitle")}</span>
        </div>
        {c.kernelState === "degraded" ? (
          <span className={css.warnChip} data-testid="draw-kernel-degraded" role="status">
            {c.t("panels.draw.kernel.degraded")}
          </span>
        ) : null}
      </header>

      {!c.kernelUsable ? (
        <div className={css.stateBox} data-testid="draw-degraded" role="status">
          <h2 className={css.stateTitle}>
            {c.kernelState === "down"
              ? c.t("panels.draw.kernel.down")
              : c.t("panels.draw.kernel.connecting")}
          </h2>
          <p className={css.hint}>{c.t("panels.draw.kernel.retryHint")}</p>
          <button
            type="button"
            className={css.button}
            data-testid="draw-retry-kernel"
            onClick={c.retryBoot}
          >
            {c.t("panels.draw.kernel.retry")}
          </button>
        </div>
      ) : c.boot.state === "loading" ? (
        <div className={css.stateBox} data-testid="draw-loading" role="status" aria-busy="true">
          <p className={css.hint}>{c.t("panels.draw.boot.loading")}</p>
        </div>
      ) : c.boot.state === "error" ? (
        <div className={css.stateBox} data-testid="draw-boot-error" role="alert">
          <h2 className={css.stateTitle}>{c.t("panels.draw.err.loadFailed")}</h2>
          {c.boot.error !== null && c.boot.error.code !== "" ? (
            <code className={css.errorCode} data-testid="draw-boot-error-code">
              {c.boot.error.code}
            </code>
          ) : null}
          {c.boot.error !== null && c.boot.error.message !== "" ? (
            <p className={css.errorDetail}>{c.boot.error.message}</p>
          ) : null}
          <button
            type="button"
            className={css.button}
            data-testid="draw-boot-retry"
            onClick={c.retryBoot}
          >
            {c.t("panels.draw.boot.retry")}
          </button>
        </div>
      ) : (
        <div className={css.body}>
          <DrawForm c={c} />
          <main className={css.main}>
            {c.notice !== null ? (
              <div className={css.notice} role="status" data-testid="draw-notice">
                {c.notice}
              </div>
            ) : null}
            <DrawResult c={c} />
            <DrawHistory c={c} />
          </main>
        </div>
      )}
    </section>
  );
}

export default DrawPanel;

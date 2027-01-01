// panels/host/PanelErrorBoundary.tsx — 每个面板实例独立的错误边界（03 §3.4）。
// componentDidCatch → PanelRegistry.setStatus(failed) + 写诊断报告（由 onError 回调注入；W3-C 仅上报回调）。

import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/ui/primitives";
import { toPanelError } from "../registry";
import type { PanelError } from "../types";
import { PanelLoadError } from "./errors";
import css from "./PanelHost.module.css";

export interface PanelErrorLabels {
  /** 标题模板，含 {name}。 */
  title: string;
  /** 错误码模板，含 {code}。 */
  code: string;
  retry: string;
  disable: string;
  backToDashboard: string;
  copy: string;
  copied: string;
}

export interface PanelErrorBoundaryProps {
  panelId: string;
  panelName: string;
  disableable: boolean;
  labels: PanelErrorLabels;
  /** 重试计数：变化时清空错误态。 */
  resetKey: number;
  onError: (error: PanelError) => void;
  onRetry: () => void;
  onDisable: () => void;
  onBackToDashboard: () => void;
  children: ReactNode;
}

interface PanelErrorBoundaryState {
  error: PanelError | null;
  copied: boolean;
}

export class PanelErrorBoundary extends Component<
  PanelErrorBoundaryProps,
  PanelErrorBoundaryState
> {
  override state: PanelErrorBoundaryState = { error: null, copied: false };

  static getDerivedStateFromError(error: unknown): PanelErrorBoundaryState {
    const code = error instanceof PanelLoadError ? "PANEL_LOAD_FAILED" : "PANEL_RENDER_ERROR";
    return { error: toPanelError(error, code), copied: false };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const panelError = toPanelError(
      error,
      error instanceof PanelLoadError ? "PANEL_LOAD_FAILED" : "PANEL_RENDER_ERROR"
    );
    if (info.componentStack !== null && info.componentStack !== "") {
      panelError.stack = `${panelError.stack ?? ""}\n${info.componentStack}`.trim();
    }
    this.setState({ error: panelError });
    this.props.onError(panelError);
  }

  override componentDidUpdate(prevProps: PanelErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, copied: false });
    }
  }

  private readonly onCopy = (): void => {
    const message =
      this.state.error === null ? "" : `${this.state.error.code}: ${this.state.error.message}`;
    try {
      void navigator.clipboard?.writeText(message).catch(() => undefined);
    } catch {
      // 剪贴板不可用：忽略
    }
    this.setState({ copied: true });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const { labels, panelName, disableable, onRetry, onDisable, onBackToDashboard } = this.props;
    return (
      <div className={css.errorCard} role="alert" data-testid="panel-error">
        <h2 className={css.errorTitle}>{labels.title.replace("{name}", panelName)}</h2>
        <span className={css.errorCode}>{labels.code.replace("{code}", error.code)}</span>
        <p className={css.errorMessage}>{error.message}</p>
        <div className={css.actions}>
          <Button variant="primary" size="sm" onClick={onRetry}>
            {labels.retry}
          </Button>
          {disableable && (
            <Button variant="outline" size="sm" onClick={onDisable}>
              {labels.disable}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onBackToDashboard}>
            {labels.backToDashboard}
          </Button>
          <Button variant="ghost" size="sm" onClick={this.onCopy}>
            {this.state.copied ? labels.copied : labels.copy}
          </Button>
        </div>
      </div>
    );
  }
}

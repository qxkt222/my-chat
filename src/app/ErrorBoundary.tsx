// app/ErrorBoundary.tsx — 壳级根错误边界：渲染崩溃时显示可恢复的兜底页（重试 / 复制错误）。
// 面板级错误由 src/panels/host/PanelErrorBoundary 处理；这里只兜壳自身。

import { Component, type ErrorInfo, type ReactNode } from "react";

export interface RootErrorBoundaryProps {
  children: ReactNode;
  /** 测试用：注入文案（缺省用 i18n 的 shells.error.*）。 */
  labels?: { title: string; desc: string; retry: string; copy: string; copied: string };
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface RootErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

const DEFAULT_LABELS = {
  title: "界面出错了",
  desc: "壳层渲染失败。可以重试，或重启应用。",
  retry: "重试",
  copy: "复制错误",
  copied: "已复制",
};

export class RootErrorBoundary extends Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
  override state: RootErrorBoundaryState = { error: null, copied: false };

  static getDerivedStateFromError(error: unknown): RootErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)), copied: false };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  private readonly retry = (): void => {
    this.setState({ error: null, copied: false });
  };

  private readonly copy = (): void => {
    const text =
      this.state.error === null ? "" : `${this.state.error.name}: ${this.state.error.message}`;
    try {
      void navigator.clipboard?.writeText(text).catch(() => undefined);
    } catch {
      // 剪贴板不可用：忽略
    }
    this.setState({ copied: true });
  };

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    const labels = this.props.labels ?? DEFAULT_LABELS;
    return (
      <div
        role="alert"
        data-testid="root-error-boundary"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "var(--mc-gap, 8px)",
          height: "100vh",
          padding: "calc(var(--mc-card-pad, 12px) * 2)",
          textAlign: "center",
          background: "var(--dsw-alias-bg-base, transparent)",
          color: "var(--dsw-alias-label-primary, inherit)",
        }}
      >
        <h1 style={{ margin: 0, fontSize: "var(--dsw-font-l-20-font-size, 20px)" }}>
          {labels.title}
        </h1>
        <p style={{ margin: 0, maxWidth: 560, color: "var(--dsw-alias-label-secondary, inherit)" }}>
          {labels.desc}
        </p>
        <code
          style={{
            fontFamily: "var(--mc-font-mono, monospace)",
            fontSize: "var(--dsw-font-xxs-12-font-size, 12px)",
          }}
        >
          {this.state.error.name}: {this.state.error.message}
        </code>
        <div style={{ display: "flex", gap: "var(--mc-gap, 8px)" }}>
          <button type="button" onClick={this.retry} data-testid="root-error-retry">
            {labels.retry}
          </button>
          <button type="button" onClick={this.copy} data-testid="root-error-copy">
            {this.state.copied ? labels.copied : labels.copy}
          </button>
        </div>
      </div>
    );
  }
}

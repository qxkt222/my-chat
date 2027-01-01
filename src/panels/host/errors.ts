// panels/host/errors.ts — 面板加载失败错误（chunk import / 模块形状非法）：错误边界据此显示 PANEL_LOAD_FAILED。

export class PanelLoadError extends Error {
  readonly code = "PANEL_LOAD_FAILED";

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "PanelLoadError";
    if (cause instanceof Error && cause.stack !== undefined) this.stack = cause.stack;
  }
}

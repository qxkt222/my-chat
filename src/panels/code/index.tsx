// panels/code/index.tsx — 代码 / 终端面板（IDE 风格工作区；W9-D 实现）。
// 布局：顶栏（面包屑 / 权限预设 / 运行）+ 左（工作区切换 + 快速打开 + 文件树）+ 中（多标签 CodeMirror 编辑器 + 面板区：
// 终端 xterm / 输出 / 作业 / 变更）+ 右（绑定的编码助手会话 preset mychat-code：对话流 + 工具/审批/提问卡 + 模型/权限）。
// 数据面只经 PanelProps.kernel（DSH 原生 workspace/workspaceFiles/terminal/job/session/permissionPresets/$events + my-chat
// prefs/providers）与 PanelProps.host（host.fs 白名单：读取数据根、保存写回）；wire 形状见 api.ts 与 docs/kernel-namespaces.md §4。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；文案分片 src/lib/i18n/v6/code.ts（前缀 panel.code.*）。

import type { ReactNode } from "react";
import { LoadingState } from "@/ui/kit";
import type { PanelProps } from "../types";
import { AssistantSidebar } from "./AssistantSidebar";
import { BottomPanel } from "./BottomPanel";
import { EditorArea } from "./EditorArea";
import { TopBar } from "./TopBar";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { useCode } from "./useCode";
import css from "./code.module.css";

/** 代码/终端面板入口组件（PanelModule.default）。 */
export default function CodePanel(props: PanelProps): ReactNode {
  const c = useCode(props);
  const t = c.t;
  if (c.kernelState !== "ready" && c.kernelState !== "degraded") {
    const down = c.kernelState === "down";
    return (
      <div className={css.root} data-panel="code" data-testid="panel-code">
        <div
          className={css.kernelGate}
          data-testid="code-kernel-gate"
          data-state={down ? "down" : "connecting"}
          role="status"
        >
          <h3 className={css.kernelTitle}>{t("panel.code.kernel.title")}</h3>
          <p className={css.kernelDesc}>
            {down ? t("panel.code.kernel.failed") : t("panel.code.kernel.starting")}
          </p>
          <LoadingState label={t("panel.code.loading")} testId="code-kernel-loading" />
        </div>
      </div>
    );
  }
  return (
    <div
      className={css.root}
      data-panel="code"
      data-testid="panel-code"
      onKeyDown={(e) => {
        // 面板内局部快捷键：Ctrl/⌘+P 打开快速打开（不占全局键，FC-14；焦点在面板内时生效）。
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
          e.preventDefault();
          c.openQuick();
        }
      }}
    >
      <TopBar c={c} />
      <div className={css.main}>
        <WorkspaceSidebar c={c} />
        <div className={css.center} data-testid="code-center">
          <EditorArea c={c} />
          <BottomPanel c={c} kernel={props.kernel} />
        </div>
        <AssistantSidebar c={c} kernel={props.kernel} />
      </div>
    </div>
  );
}

/** 导航离开时保留挂载（终端流 / 打开的标签保留；壳 LRU 上限 2 个）。 */
export const keepAlive = true;

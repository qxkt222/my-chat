// ui/kit/AppShell.tsx — L2 kit 命名出口：应用外框（实现位于 src/shell/ShellLayout，避免 kit ↔ shell 循环依赖）。

export { ShellLayout as AppShell } from "@/shell/ShellLayout";
export type { ShellLayoutProps } from "@/shell/ShellLayout";

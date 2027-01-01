// ui/kit/index.ts — L2 业务组件公共出口（不导出 AppShell 以避免 kit ↔ shell 循环；从 ./AppShell 直接取）。

export { EmptyState, ErrorState, LoadingState, Skeleton } from "./StateViews";
export type {
  EmptyStateProps,
  ErrorStateProps,
  LoadingStateProps,
  SkeletonProps,
} from "./StateViews";
export { ListRow } from "./ListRow";
export type { ListRowProps } from "./ListRow";
export { ActivityRow } from "./ActivityRow";
export type { ActivityRowProps, ActivityStatus } from "./ActivityRow";
export { MediaFrame } from "./MediaFrame";
export type { MediaFrameProps } from "./MediaFrame";
export { Markdown, safeMarkdownUrl, safeMarkdownImageUrl } from "./Markdown";
export type { MarkdownProps } from "./Markdown";
export { ModelPicker } from "./ModelPicker";
export type { ModelOption, ModelPickerProps } from "./ModelPicker";
export { ToastHost } from "./ToastHost";
export { NotificationCenter } from "./NotificationCenter";
export type { NotificationCenterProps } from "./NotificationCenter";
export { ConfirmDialog } from "./ConfirmDialog";
export { JsonTree } from "./JsonTree";
export type { JsonTreeProps } from "./JsonTree";
export { DiffViewer } from "./DiffViewer";
export type { DiffViewerProps } from "./DiffViewer";
export { diffLines, parseUnifiedPatch, buildDiff, splitLines } from "./lineDiff";
export type { DiffLine, DiffLineType, DiffStats, LineDiffResult } from "./lineDiff";
export { AttachmentChip, formatBytes } from "./AttachmentChip";
export type { AttachmentChipProps, AttachmentStatus } from "./AttachmentChip";
export { ToolCallCard } from "./ToolCallCard";
export type { ToolCallCardProps, ToolCallStatus } from "./ToolCallCard";
export { ApprovalCard } from "./ApprovalCard";
export type {
  ApprovalCardProps,
  ApprovalDecision,
  ApprovalRequestView,
  ApprovalRisk,
} from "./ApprovalCard";
export { QuestionCard } from "./QuestionCard";
export type {
  QuestionAnswer,
  QuestionCardProps,
  QuestionInput,
  QuestionOption,
} from "./QuestionCard";
export { VirtualList, computeVirtualWindow } from "./VirtualList";
export type { VirtualListProps, VirtualWindow } from "./VirtualList";
export { KernelGate } from "./KernelGate";
export type { KernelGateProps } from "./KernelGate";

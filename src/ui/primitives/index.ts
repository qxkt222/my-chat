// ui/primitives — L1 无业务依赖控件，移植自 DSH @deepseek-ai/dsh-client-ui-primitives（MIT）。
// 规则（03 §2.4）：无业务 import；只吃 --dsw-alias-* / --mc-* token；label 等文案一律 props 化。
// 未移植（重依赖 / 渲染器，W7-A 评估补齐）：Tooltip、HoverCard、Menu/MenuItemButton、JsonTree、PathLabel、
// TerminalBlock、DiffBlock、Markdown 渲染器、UserMessageBubble 之外的消息渲染组件。
export { Button } from "./Button";
export type { ButtonVariant } from "./Button";
export { Checkbox } from "./Checkbox";
export { Input } from "./Input";
export { InlineEditor } from "./InlineEditor";
export { SegmentedControl } from "./SegmentedControl";
export type { SegmentedControlOption } from "./SegmentedControl";
export { SegmentedTabs } from "./SegmentedTabs";
export type { SegmentedTab } from "./SegmentedTabs";
export { Pill } from "./Pill";
export { Tag } from "./Tag";
export type { TagTone } from "./Tag";
export { StateDot } from "./StateDot";
export type { StateDotState } from "./StateDot";
export { DisclosureRow } from "./DisclosureRow";
export type { DisclosureRowProps } from "./DisclosureRow";
export { MarqueeText, useHoverMarquee } from "./Marquee";
export type { HoverMarquee, HoverMarqueeOptions, MarqueeTextProps } from "./Marquee";
export { TextShimmer } from "./TextShimmer";
export type { TextShimmerProps } from "./TextShimmer";
export { AnimatedRows } from "./AnimatedRows";
export type { AnimatedRowsProps } from "./AnimatedRows";
export { Switch } from "./Switch";
export { ShortcutKeys } from "./ShortcutKeys";
export { DropZone } from "./DropZone";
export type { DropZoneProps, DropZoneRect } from "./DropZone";
export { UserMessageBubble } from "./UserMessageBubble";
export type { UserMessageBubbleProps } from "./UserMessageBubble";
export { ConfigField } from "./ConfigField";
export type { ConfigFieldProps } from "./ConfigField";
export { SearchField } from "./SearchField";
export { RetryLabel } from "./RetryLabel";
export { ConnectionIndicator } from "./ConnectionIndicator";
export type { ConnectionIndicatorState } from "./ConnectionIndicator";
export { Modal } from "./Modal";
export { Toast } from "./Toast";
export { RiskConfirmation } from "./RiskConfirmation";
export type { RiskConfirmationProps } from "./RiskConfirmation";
export { ImageLightbox } from "./ImageLightbox";
export type { ImageLightboxLabels } from "./ImageLightbox";
export {
  useModalLayer,
  closeTopModal,
  isBehindModal,
  menuPopupSelector,
  modalSelector,
} from "./useModalLayer";
export { installIconSprite } from "./icons/sprite";
export * from "./icons";

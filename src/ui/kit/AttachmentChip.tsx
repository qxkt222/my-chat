// ui/kit/AttachmentChip.tsx — 附件芯片（聊天输入区/消息附件：名称 · 大小 · 状态 · 进度 · 移除）。

import type { ReactNode } from "react";
import clsx from "clsx";
import { useT } from "@/lib/i18n";
import css from "./kit.module.css";

export type AttachmentStatus = "ready" | "uploading" | "failed";

export interface AttachmentChipProps {
  name: string;
  /** 字节数（显示 B / KB / MB）。 */
  size?: number;
  /** 类型提示（image / audio / video / file …，仅用于 data-kind 与图标占位）。 */
  kind?: string;
  status?: AttachmentStatus;
  /** 上传进度 0..100（status = uploading 时显示）。 */
  progress?: number;
  icon?: ReactNode;
  onRemove?: () => void;
  removeLabel?: string;
  className?: string;
  testId?: string;
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentChip(props: AttachmentChipProps): ReactNode {
  const t = useT();
  const {
    name,
    size,
    kind = "file",
    status = "ready",
    progress,
    icon,
    onRemove,
    removeLabel,
    className,
    testId,
  } = props;
  const sizeText = size === undefined ? "" : formatBytes(size);
  return (
    <span
      className={clsx(css.attachmentChip, className)}
      data-kind={kind}
      data-status={status}
      data-testid={testId ?? "attachment-chip"}
    >
      <span className={css.attachmentIcon} aria-hidden="true">
        {icon ?? kind.slice(0, 1).toUpperCase()}
      </span>
      <span className={css.attachmentBody}>
        <span className={css.attachmentName} title={name}>
          {name}
        </span>
        <span className={css.attachmentMeta}>
          {status === "uploading" && (
            <span data-testid="attachment-status">
              {t("kit.attachment.uploading")}
              {progress === undefined ? "" : ` ${Math.round(progress)}%`}
            </span>
          )}
          {status === "failed" && (
            <span className={css.attachmentFailed} data-testid="attachment-status">
              {t("kit.attachment.failed")}
            </span>
          )}
          {status === "ready" && sizeText !== "" && (
            <span data-testid="attachment-size">{sizeText}</span>
          )}
        </span>
        {status === "uploading" && progress !== undefined && (
          <span className={css.attachmentProgress} aria-hidden="true">
            <span
              className={css.attachmentProgressFill}
              style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
            />
          </span>
        )}
      </span>
      {onRemove !== undefined && (
        <button
          type="button"
          className={css.attachmentRemove}
          aria-label={removeLabel ?? t("kit.attachment.remove")}
          data-testid="attachment-remove"
          onClick={onRemove}
        >
          ×
        </button>
      )}
    </span>
  );
}

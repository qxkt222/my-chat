// ui/kit/MediaFrame.tsx — 媒体框（封面/头像/缩略图统一圆角、比例、懒加载占位；03 §2.3）。

import { useState, type ReactNode } from "react";
import clsx from "clsx";
import css from "./kit.module.css";

export interface MediaFrameProps {
  src?: string;
  alt: string;
  /** CSS aspect-ratio，如 "16 / 9"、"1 / 1"。 */
  aspect?: string;
  className?: string;
  fallback?: ReactNode;
  onClick?: () => void;
}

export function MediaFrame(props: MediaFrameProps): ReactNode {
  const { src, alt, aspect = "1 / 1", className, fallback, onClick } = props;
  const [failed, setFailed] = useState(false);
  const showImage = src !== undefined && src !== "" && !failed;
  const content = showImage ? (
    <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />
  ) : (
    <div className={css.mediaFrameFallback}>{fallback}</div>
  );
  if (onClick !== undefined) {
    return (
      <button
        type="button"
        className={clsx(css.mediaFrame, className)}
        style={{ aspectRatio: aspect }}
        onClick={onClick}
        data-testid="media-frame"
      >
        {content}
      </button>
    );
  }
  return (
    <div
      className={clsx(css.mediaFrame, className)}
      style={{ aspectRatio: aspect }}
      data-testid="media-frame"
    >
      {content}
    </div>
  );
}

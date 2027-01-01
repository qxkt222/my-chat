// panels/video/VideoFeedback.tsx — 视频面板操作结果横幅（错误码文案 + 关闭）/ 成功提示（W9-C）。

import type { ReactNode } from "react";
import type { VideoController } from "./useVideo";
import css from "./video.module.css";

export function VideoFeedback({ c }: { c: VideoController }): ReactNode {
  if (c.banner === null && c.notice === null) return null;
  return (
    <>
      {c.banner !== null ? (
        <div
          className={css.banner}
          role="alert"
          data-testid="video-banner"
          data-code={c.banner.code}
        >
          <span className={css.bannerText}>
            {c.t(c.bannerKey ?? "panel.video.err.prefix")}
            {c.banner.code !== "" ? ` (${c.banner.code})` : ""}
          </span>
          <button
            type="button"
            className={css.tagButton}
            data-testid="video-banner-dismiss"
            onClick={c.dismissBanner}
          >
            ×
          </button>
        </div>
      ) : null}
      {c.notice !== null ? (
        <div className={css.notice} role="status" data-testid="video-notice">
          {c.notice}
        </div>
      ) : null}
    </>
  );
}

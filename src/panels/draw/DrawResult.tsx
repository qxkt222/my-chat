// panels/draw/DrawResult.tsx — 结果区（W7-D）：空态 / 生成中（进度流）/ 失败 / 已取消 / 结果图
// + 「送入图库（或在图库中查看）」与「继续编辑（回填参数）」。

import type { ReactNode } from "react";
import type { DrawController } from "./useDraw";
import { describeDrawError } from "./i18n";
import { formatElapsed, mediaUrl, phaseLabelKey, providerLabelKey } from "./logic";
import type { ResultImage } from "./api";
import css from "./draw.module.css";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function IngestLine({ c, image }: { c: DrawController; image: ResultImage }): ReactNode {
  const ing = image.ingest;
  if (ing.state === "ingesting") {
    return <span className={css.ingestPending}>{c.t("panels.draw.result.ingesting")}</span>;
  }
  if (ing.state === "done") {
    return (
      <span className={css.ingestDone} data-state="done">
        {ing.deduped
          ? c.t("panels.draw.result.ingestedDeduped")
          : c.t("panels.draw.result.ingested")}
      </span>
    );
  }
  if (ing.state === "failed") {
    return (
      <span className={css.ingestFailed} role="alert" data-state="failed">
        {c.t("panels.draw.result.ingestFailed", { message: ing.error ?? "" })}
      </span>
    );
  }
  return (
    <span className={css.ingestPending} data-state="pending">
      {c.t("panels.draw.result.ingestPending")}
    </span>
  );
}

function ResultCard({
  c,
  image,
  index,
}: {
  c: DrawController;
  image: ResultImage;
  index: number;
}): ReactNode {
  const src = mediaUrl(image.relPath);
  const ing = image.ingest;
  const inGallery = ing.state === "done" && ing.assetId !== null;
  return (
    <figure className={css.resultCard} data-testid={`draw-result-card-${index}`}>
      {src !== null ? (
        <img
          className={css.resultImage}
          data-testid={`draw-result-image-${index}`}
          src={src}
          alt={c.t("panels.draw.result.imageAlt", { index: index + 1 })}
          loading="lazy"
        />
      ) : (
        <div className={css.resultImageMissing} data-testid={`draw-result-missing-${index}`}>
          {c.t("panels.draw.history.noImage")}
        </div>
      )}
      <figcaption className={css.resultCaption}>
        <div className={css.resultMetaLine}>
          <span className={css.metaMono}>{image.relPath}</span>
          <span>{formatBytes(image.bytes)}</span>
        </div>
        <div className={css.resultMetaLine}>
          <IngestLine c={c} image={image} />
        </div>
        <div className={css.resultActions}>
          {inGallery ? (
            <button
              type="button"
              className={css.button}
              data-testid={`draw-result-open-${index}`}
              onClick={() => {
                if (ing.assetId !== null) c.openInGallery(ing.assetId);
              }}
            >
              {c.t("panels.draw.result.openInGallery")}
            </button>
          ) : (
            <button
              type="button"
              className={css.button}
              data-testid={`draw-result-ingest-${index}`}
              disabled={ing.state === "ingesting"}
              onClick={() => {
                c.retryIngest(index);
              }}
            >
              {c.t("panels.draw.result.toGallery")}
            </button>
          )}
          <button
            type="button"
            className={css.buttonGhost}
            data-testid={`draw-result-continue-${index}`}
            onClick={c.continueFromJob}
          >
            {c.t("panels.draw.result.continueEdit")}
          </button>
        </div>
      </figcaption>
    </figure>
  );
}

export function DrawResult({ c }: { c: DrawController }): ReactNode {
  const job = c.job;

  if (job === null) {
    return (
      <section className={css.resultPane} data-testid="draw-empty">
        <h2 className={css.resultTitle}>{c.t("panels.draw.result.title")}</h2>
        <div className={css.emptyBox}>
          <p className={css.emptyTitle}>{c.t("panels.draw.result.empty")}</p>
          <p className={css.hint}>{c.t("panels.draw.result.emptyHint")}</p>
        </div>
      </section>
    );
  }

  if (job.status === "running") {
    const percent = Math.max(0, Math.min(100, job.progress));
    return (
      <section
        className={css.resultPane}
        data-testid="draw-progress"
        role="status"
        aria-busy="true"
      >
        <h2 className={css.resultTitle}>{c.t("panels.draw.result.progressTitle")}</h2>
        <p className={css.progressPrompt} title={job.params.prompt}>
          {job.params.prompt}
        </p>
        <div className={css.progressRow}>
          <span data-testid="draw-progress-label">{c.t(phaseLabelKey(job.phase))}</span>
          <span className={css.metaMono} data-testid="draw-progress-percent">
            {percent}%
          </span>
        </div>
        <div
          className={css.progressTrack}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className={css.progressBar} style={{ width: `${percent}%` }} />
        </div>
      </section>
    );
  }

  if (job.status === "canceled") {
    return (
      <section className={css.resultPane} data-testid="draw-canceled">
        <h2 className={css.resultTitle}>{c.t("panels.draw.result.title")}</h2>
        <p className={css.canceledText} role="status">
          {c.t("panels.draw.result.canceled")}
        </p>
        <p className={css.hint} title={job.params.prompt}>
          {job.params.prompt}
        </p>
      </section>
    );
  }

  if (job.status === "error") {
    const desc = describeDrawError(c.t, job.error);
    return (
      <section className={css.resultPane} data-testid="draw-error" role="alert">
        <h2 className={css.resultTitle}>{c.t("panels.draw.result.errorTitle")}</h2>
        <div className={css.errorBox}>
          <p className={css.errorTitle} data-testid="draw-error-title">
            {desc.title}
          </p>
          {desc.code !== "" ? (
            <code className={css.errorCode} data-testid="draw-error-code">
              {desc.code}
            </code>
          ) : null}
          {desc.detail !== "" ? (
            <p className={css.errorDetail} data-testid="draw-error-detail">
              {desc.detail}
            </p>
          ) : null}
        </div>
      </section>
    );
  }

  // done
  const seedText =
    job.seed !== null
      ? c.t("panels.draw.result.seed", { seed: job.seed })
      : c.t("panels.draw.result.randomSeed");
  return (
    <section className={css.resultPane} data-testid="draw-result">
      <div className={css.resultHeader}>
        <h2 className={css.resultTitle}>{c.t("panels.draw.result.title")}</h2>
        <div className={css.resultMeta} data-testid="draw-result-meta">
          <span data-testid="draw-result-seed">{seedText}</span>
          <span data-testid="draw-result-elapsed">
            {c.t("panels.draw.result.elapsed", {
              seconds: formatElapsed(job.elapsedMs ?? 0),
            })}
          </span>
          <span>
            {c.t("panels.draw.result.provider", {
              provider: c.t(providerLabelKey(job.params.provider)),
            })}
          </span>
          <span>{c.t("panels.draw.result.size", { size: job.params.size })}</span>
        </div>
      </div>
      <p className={css.resultPrompt} title={job.params.prompt} data-testid="draw-result-prompt">
        {job.params.prompt}
      </p>
      <div className={css.resultGrid}>
        {job.images.map((img, i) => (
          <ResultCard key={`${img.relPath}-${String(i)}`} c={c} image={img} index={i} />
        ))}
      </div>
    </section>
  );
}

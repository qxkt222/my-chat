// panels/draw/DrawForm.tsx — 绘图参数侧栏（W7-D）：提示词/反向/尺寸/步数/CFG/种子/采样器 +
// 服务商选择与服务设置（baseUrl/model/apiKey）+ 连接测试 + 内置 sd-server 状态（经 runtimes）+ 生成/取消。

import type { ReactNode } from "react";
import type { DrawController } from "./useDraw";
import {
  providerDescKey,
  providerLabelKey,
  resolveProvider,
  sizeOptionsFor,
  type FormField,
} from "./logic";
import { isImageProviderId } from "./types";
import css from "./draw.module.css";

function FieldError({ c, field }: { c: DrawController; field: FormField }): ReactNode {
  const key = c.fieldErrors[field];
  if (key === undefined) return null;
  return (
    <span
      className={css.fieldError}
      id={`draw-${field}-error`}
      role="alert"
      data-testid={`draw-field-error-${field}`}
    >
      {c.t(key)}
    </span>
  );
}

function ProbeStatus({ c }: { c: DrawController }): ReactNode {
  const p = c.probeState;
  if (p.state === "idle") return null;
  if (p.state === "probing") {
    return (
      <span className={css.probePending} data-testid="draw-probe-status" role="status">
        {c.t("panels.draw.probing")}
      </span>
    );
  }
  if (p.state === "error") {
    const err = p.error;
    return (
      <span className={css.probeError} data-testid="draw-probe-status" role="alert">
        {c.t("panels.draw.probeFailed", { message: err?.message ?? "" })}
      </span>
    );
  }
  const result = p.result;
  if (result === null) return null;
  if (!result.online) {
    return (
      <span className={css.probeOffline} data-testid="draw-probe-status" data-online="false">
        {result.error !== null
          ? c.t("panels.draw.probeFailed", { message: result.error })
          : c.t("panels.draw.probeOffline")}
      </span>
    );
  }
  const label =
    result.models.length === 0 && result.samplers.length === 0
      ? c.t("panels.draw.probeOnlineNoModels")
      : c.t("panels.draw.probeOnline", {
          models: result.models.length,
          samplers: result.samplers.length,
        });
  return (
    <span className={css.probeOnline} data-testid="draw-probe-status" data-online="true">
      {label}
    </span>
  );
}

function SdBox({ c }: { c: DrawController }): ReactNode {
  const sd = c.sd;
  const status = sd.status;
  let statusText = c.t("panels.draw.sd.unknown");
  let tone = css.sdUnknown;
  if (sd.state === "loading" || (sd.busy && status === null)) {
    statusText = c.t("panels.draw.probing");
  } else if (sd.state === "error") {
    statusText = c.t("panels.draw.sd.error", { message: sd.errorMessage ?? "" });
    tone = css.sdError;
  } else if (status !== null) {
    if (status.running) {
      statusText = c.t("panels.draw.sd.running", { port: status.port ?? "?" });
      tone = css.sdRunning;
    } else if (status.error !== null) {
      statusText = c.t("panels.draw.sd.error", { message: status.error });
      tone = css.sdError;
    } else {
      statusText = c.t("panels.draw.sd.stopped");
      tone = css.sdStopped;
    }
  }
  const running = status?.running === true;
  const sdErrorKey = sd.errorKey;
  const sdErrorMsg = sd.errorMessage;
  return (
    <section className={css.sdBox} data-testid="draw-sd" aria-label={c.t("panels.draw.sd.title")}>
      <div className={css.sectionTitle}>{c.t("panels.draw.sd.title")}</div>
      <div
        className={`${css.sdStatus} ${tone}`}
        data-testid="draw-sd-status"
        data-running={running ? "true" : "false"}
      >
        {statusText}
      </div>
      {sdErrorKey !== null ? (
        <div className={css.fieldError} role="alert" data-testid="draw-sd-error">
          {c.t(sdErrorKey)}
        </div>
      ) : null}
      {sd.errorKey === null && sdErrorMsg !== null && sd.state !== "error" ? (
        <div className={css.fieldError} role="alert" data-testid="draw-sd-error">
          {c.t("panels.draw.err.sdFailed", { message: sdErrorMsg })}
        </div>
      ) : null}
      <div className={css.sdActions}>
        <button
          type="button"
          className={css.button}
          data-testid="draw-sd-start"
          disabled={sd.busy || running || !c.kernelUsable}
          onClick={c.startSd}
        >
          {sd.busy ? c.t("panels.draw.sd.starting") : c.t("panels.draw.sd.start")}
        </button>
        <button
          type="button"
          className={css.button}
          data-testid="draw-sd-stop"
          disabled={sd.busy || !running || !c.kernelUsable}
          onClick={c.stopSd}
        >
          {c.t("panels.draw.sd.stop")}
        </button>
        <button
          type="button"
          className={css.buttonGhost}
          data-testid="draw-sd-refresh"
          disabled={sd.busy || !c.kernelUsable}
          onClick={c.refreshSd}
        >
          {c.t("panels.draw.sd.refresh")}
        </button>
      </div>
      <p className={css.hint}>{c.t("panels.draw.sd.hint")}</p>
    </section>
  );
}

export function DrawForm({ c }: { c: DrawController }): ReactNode {
  const { form, fieldErrors } = c;
  const meta = resolveProvider(c.providers, form.provider);
  const isSdLocal = form.provider === "sd-local";
  const isOpenAiImages = form.provider === "openai-images";
  const running = c.job !== null && c.job.status === "running";
  const sizeOptions = sizeOptionsFor(form.size);
  const probeResult = c.probeState.state === "done" ? c.probeState.result : null;
  const keyCfg = c.keys?.configured === true;
  const apiKeyPlaceholder = keyCfg
    ? c.t("panels.draw.apiKeyConfigured", { masked: c.keys?.masked ?? "" })
    : c.t("panels.draw.apiKeyPlaceholder");

  return (
    <aside className={css.sidebar} data-testid="draw-form">
      {/* ── 提示词 ── */}
      <section className={css.section}>
        <label className={css.label} htmlFor="draw-prompt-input">
          {c.t("panels.draw.prompt")}
        </label>
        <textarea
          id="draw-prompt-input"
          className={css.textarea}
          data-testid="draw-prompt"
          aria-label={c.t("panels.draw.prompt")}
          aria-invalid={fieldErrors.prompt !== undefined}
          rows={3}
          value={form.prompt}
          placeholder={c.t("panels.draw.promptPlaceholder")}
          onChange={(e) => {
            c.setField("prompt", e.target.value);
          }}
        />
        <FieldError c={c} field="prompt" />
        <label className={css.label} htmlFor="draw-negative-input">
          {c.t("panels.draw.negative")}
        </label>
        <textarea
          id="draw-negative-input"
          className={css.textarea}
          data-testid="draw-negative"
          aria-label={c.t("panels.draw.negative")}
          rows={2}
          value={form.negative}
          placeholder={c.t("panels.draw.negativePlaceholder")}
          onChange={(e) => {
            c.setField("negative", e.target.value);
          }}
        />
      </section>

      {/* ── 生成参数 ── */}
      <section className={css.section}>
        <div className={css.sectionTitle}>{c.t("panels.draw.paramsSection")}</div>
        <div className={css.grid2}>
          <div className={css.field}>
            <label className={css.label} htmlFor="draw-size-input">
              {c.t("panels.draw.size")}
            </label>
            <select
              id="draw-size-input"
              className={css.input}
              data-testid="draw-size"
              aria-label={c.t("panels.draw.size")}
              aria-invalid={fieldErrors.size !== undefined}
              value={form.size}
              onChange={(e) => {
                c.setField("size", e.target.value);
              }}
            >
              {sizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
            <FieldError c={c} field="size" />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="draw-steps-input">
              {c.t("panels.draw.steps")}
            </label>
            <input
              id="draw-steps-input"
              className={css.input}
              data-testid="draw-steps"
              aria-label={c.t("panels.draw.steps")}
              aria-invalid={fieldErrors.steps !== undefined}
              type="number"
              min={1}
              max={150}
              step={1}
              value={form.steps}
              onChange={(e) => {
                c.setField("steps", e.target.value);
              }}
            />
            <FieldError c={c} field="steps" />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="draw-cfg-input">
              {c.t("panels.draw.cfg")}
            </label>
            <input
              id="draw-cfg-input"
              className={css.input}
              data-testid="draw-cfg"
              aria-label={c.t("panels.draw.cfg")}
              aria-invalid={fieldErrors.cfg !== undefined}
              type="number"
              min={0}
              max={30}
              step={0.1}
              value={form.cfg}
              onChange={(e) => {
                c.setField("cfg", e.target.value);
              }}
            />
            <FieldError c={c} field="cfg" />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="draw-seed-input">
              {c.t("panels.draw.seed")}
            </label>
            <input
              id="draw-seed-input"
              className={css.input}
              data-testid="draw-seed"
              aria-label={c.t("panels.draw.seed")}
              aria-invalid={fieldErrors.seed !== undefined}
              type="number"
              step={1}
              value={form.seed}
              title={c.t("panels.draw.seedHint")}
              placeholder={c.t("panels.draw.seedHint")}
              onChange={(e) => {
                c.setField("seed", e.target.value);
              }}
            />
            <FieldError c={c} field="seed" />
          </div>
        </div>
        <div className={css.field}>
          <label className={css.label} htmlFor="draw-sampler-input">
            {c.t("panels.draw.sampler")}
          </label>
          <input
            id="draw-sampler-input"
            className={css.input}
            data-testid="draw-sampler"
            aria-label={c.t("panels.draw.sampler")}
            list="draw-sampler-options"
            value={form.sampler}
            placeholder={c.t("panels.draw.samplerPlaceholder")}
            onChange={(e) => {
              c.setField("sampler", e.target.value);
            }}
          />
          {probeResult !== null && probeResult.samplers.length > 0 ? (
            <datalist id="draw-sampler-options">
              {probeResult.samplers.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          ) : null}
        </div>
      </section>

      {/* ── 服务设置 ── */}
      <section className={css.section}>
        <div className={css.sectionTitle}>{c.t("panels.draw.serviceSection")}</div>
        <div className={css.field}>
          <label className={css.label} htmlFor="draw-provider-input">
            {c.t("panels.draw.provider")}
          </label>
          <select
            id="draw-provider-input"
            className={css.input}
            data-testid="draw-provider"
            aria-label={c.t("panels.draw.provider")}
            value={form.provider}
            onChange={(e) => {
              if (isImageProviderId(e.target.value)) c.changeProvider(e.target.value);
            }}
          >
            {c.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {c.t(providerLabelKey(p.id))}
              </option>
            ))}
          </select>
          <p className={css.hint} data-testid="draw-provider-desc">
            {c.t(providerDescKey(form.provider))}
          </p>
        </div>

        {meta.needsBaseUrl ? (
          <div className={css.field}>
            <label className={css.label} htmlFor="draw-base-url-input">
              {c.t("panels.draw.baseUrl")}
            </label>
            <input
              id="draw-base-url-input"
              className={css.input}
              data-testid="draw-base-url"
              aria-label={c.t("panels.draw.baseUrl")}
              aria-invalid={fieldErrors.baseUrl !== undefined}
              type="url"
              value={form.baseUrl}
              placeholder={c.t("panels.draw.baseUrlPlaceholder")}
              onChange={(e) => {
                c.setField("baseUrl", e.target.value);
              }}
            />
            <FieldError c={c} field="baseUrl" />
          </div>
        ) : null}

        {!isSdLocal ? (
          <div className={css.field}>
            <label className={css.label} htmlFor="draw-model-input">
              {c.t("panels.draw.model")}
            </label>
            <input
              id="draw-model-input"
              className={css.input}
              data-testid="draw-model"
              aria-label={c.t("panels.draw.model")}
              aria-invalid={fieldErrors.model !== undefined}
              list="draw-model-options"
              value={form.model}
              placeholder={c.t("panels.draw.modelPlaceholder")}
              onChange={(e) => {
                c.setField("model", e.target.value);
              }}
            />
            <FieldError c={c} field="model" />
            {probeResult !== null && probeResult.models.length > 0 ? (
              <datalist id="draw-model-options">
                {probeResult.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            ) : null}
            {form.provider === "comfyui" || form.provider === "sdwebui" ? (
              <p className={css.hint}>{c.t("panels.draw.modelHint")}</p>
            ) : null}
          </div>
        ) : null}

        {isOpenAiImages ? (
          <div className={css.field}>
            <label className={css.label} htmlFor="draw-api-key-input">
              {c.t("panels.draw.apiKey")}
            </label>
            <input
              id="draw-api-key-input"
              className={css.input}
              data-testid="draw-api-key"
              aria-label={c.t("panels.draw.apiKey")}
              type="password"
              autoComplete="off"
              value={form.apiKey}
              placeholder={apiKeyPlaceholder}
              onChange={(e) => {
                c.setField("apiKey", e.target.value);
              }}
            />
            <p className={css.hint}>{c.t("panels.draw.apiKeyLocalNote")}</p>
          </div>
        ) : null}

        <div className={css.probeRow}>
          <button
            type="button"
            className={css.button}
            data-testid="draw-probe"
            disabled={c.probeState.state === "probing" || !c.kernelUsable}
            onClick={c.probe}
          >
            {c.probeState.state === "probing"
              ? c.t("panels.draw.probing")
              : c.t("panels.draw.probe")}
          </button>
          <ProbeStatus c={c} />
        </div>
      </section>

      {isSdLocal ? <SdBox c={c} /> : null}

      {/* ── 生成 / 取消 ── */}
      <div className={css.actions}>
        <button
          type="button"
          className={css.primary}
          data-testid="draw-generate"
          disabled={running || !c.kernelUsable}
          onClick={c.generate}
        >
          {running ? c.t("panels.draw.generating") : c.t("panels.draw.generate")}
        </button>
        {running ? (
          <button type="button" className={css.button} data-testid="draw-cancel" onClick={c.cancel}>
            {c.t("panels.draw.cancel")}
          </button>
        ) : null}
      </div>
    </aside>
  );
}

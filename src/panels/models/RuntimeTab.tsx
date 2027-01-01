// panels/models/RuntimeTab.tsx — 本地运行时页：llama-server / sd-server / whisper / OCR 语言包的状态与启停。
// 数据面：runtimes ns（componentsStatus / componentsStart / componentsStop / llamaStatus / sdStatus，W5-F；
// 经 host.call 白名单代理）+ providers/runtime（llama 固定端口）+ DSH 原生 llm/listProviders；
// 文件选择走 host.dialog.openFile，OCR/whisper 下载走 host.components。
import { useCallback, useState, type ReactNode } from "react";
import { Button, Input } from "@/ui/primitives";
import type { JsonObject, KernelClient } from "@/kernel/types";
import type { PanelHostApi } from "@/host/types";
import {
  componentsStart,
  componentsStatus,
  componentsStop,
  llamaStatus,
  llmListProviders,
  runtimeGet,
  runtimeSet,
  sdStatus,
} from "./api";
import {
  classifyError,
  formatBytes,
  normalizeComponentStatus,
  normalizeLlmProviders,
  normalizeProcStatus,
  normalizeRuntime,
  type ClassifiedError,
} from "./logic";
import type {
  ComponentStatus,
  KnownErrorCode,
  LlmProvider,
  ProcStatus,
  RuntimeInfo,
} from "./types";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { ModelsT } from "./i18n";
import css from "./models.module.css";

export interface RuntimeTabProps {
  kernel: KernelClient;
  host: PanelHostApi;
  t: ModelsT;
  readonly?: boolean;
}

interface WhisperModelInfo {
  present: boolean;
  path: string;
}

interface RuntimeData {
  components: ComponentStatus[];
  llama: ProcStatus;
  sd: ProcStatus;
  runtime: RuntimeInfo;
  providers: LlmProvider[];
  whisperModel: WhisperModelInfo | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseIntStrict(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function RuntimeTab({ kernel, host, t, readonly = false }: RuntimeTabProps): ReactNode {
  const load = useCallback(async (): Promise<RuntimeData> => {
    const [compRaw, llamaRaw, sdRaw, rtRaw, providersRaw] = await Promise.all([
      componentsStatus(kernel),
      llamaStatus(kernel),
      sdStatus(kernel),
      runtimeGet(kernel),
      llmListProviders(kernel),
    ]);
    let whisperModel: WhisperModelInfo | null = null;
    try {
      const ws = asRecord(await host.components.whisperStatus());
      const path =
        typeof ws["modelPath"] === "string"
          ? ws["modelPath"]
          : typeof ws["model_path"] === "string"
            ? ws["model_path"]
            : "";
      whisperModel = {
        present:
          ws["modelPresent"] === true || ws["model_present"] === true || ws["installed"] === true,
        path,
      };
    } catch {
      whisperModel = null;
    }
    return {
      components: normalizeComponentStatus(compRaw),
      llama: normalizeProcStatus(llamaRaw),
      sd: normalizeProcStatus(sdRaw),
      runtime: normalizeRuntime(rtRaw),
      providers: normalizeLlmProviders(providersRaw),
      whisperModel,
    };
  }, [host, kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const data = loader.data;

  const [portInputEdit, setPortInputEdit] = useState<string | null>(null);
  const portInput = portInputEdit ?? (data !== null ? String(data.runtime.llamaPort) : "");
  const [ctxInput, setCtxInput] = useState("4096");
  const [gpuInput, setGpuInput] = useState("0");
  const [llamaModel, setLlamaModel] = useState("");
  const [sdModel, setSdModel] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const isReadonly =
    readonly || loader.error?.known === "SCHEMA_TOO_NEW" || error?.known === "SCHEMA_TOO_NEW";

  const run = useCallback(
    (key: string, job: () => Promise<void>): void => {
      if (busy !== "") return;
      setBusy(key);
      setError(null);
      setMessage("");
      void (async () => {
        try {
          await job();
          reload();
        } catch (err) {
          setError(classifyError(err));
        } finally {
          setBusy("");
        }
      })();
    },
    [busy, reload]
  );

  const handleSavePort = useCallback((): void => {
    if (isReadonly) return;
    const port = parseIntStrict(portInput);
    if (port === null || port < 1 || port > 65535) {
      setError({
        code: "providers/invalid-runtime",
        message: t("panel.models.runtime.portHint"),
        known: null,
      });
      return;
    }
    run("port", async () => {
      await runtimeSet(kernel, port);
      setMessage(t("panel.models.savedRestart"));
    });
  }, [isReadonly, kernel, portInput, run, t]);

  const pickModel = useCallback(
    (target: "llama" | "sdcpp"): void => {
      if (isReadonly) return;
      setError(null);
      void (async () => {
        try {
          const picked = await host.dialog.openFile({
            filters: [
              {
                name: target === "llama" ? "GGUF" : "Model",
                extensions: target === "llama" ? ["gguf"] : ["safetensors", "ckpt", "gguf"],
              },
            ],
          });
          if (picked === "") return;
          if (target === "llama") setLlamaModel(picked);
          else setSdModel(picked);
        } catch (err) {
          setError({ code: "host/dialog", message: errorText(err), known: null });
        }
      })();
    },
    [host, isReadonly]
  );

  const llamaComponent = data?.components.find((c) => c.id === "llama");
  const sdComponent = data?.components.find((c) => c.id === "sdcpp");
  const whisperComponent = data?.components.find((c) => c.id === "whisper");
  const ocrComponent = data?.components.find((c) => c.id === "ocr-data");

  const handleStartLlama = useCallback((): void => {
    if (isReadonly) return;
    setError(null);
    if (llamaModel === "") {
      setError({
        code: "runtimes/no-model",
        message: t("panel.models.runtime.noModelPicked"),
        known: null,
      });
      return;
    }
    const ctx = parseIntStrict(ctxInput);
    const gpu = Number(gpuInput.trim() === "" ? "0" : gpuInput.trim());
    const config: JsonObject = {
      modelPath: llamaModel,
      ctxSize: ctx === null || ctx <= 0 ? 4096 : ctx,
      nGpuLayers: Number.isFinite(gpu) ? gpu : 0,
    };
    if (llamaComponent?.path !== null && llamaComponent?.path !== undefined) {
      config["serverPath"] = llamaComponent.path;
    }
    const port = parseIntStrict(portInput);
    if (port !== null && port >= 1 && port <= 65535) config["port"] = port;
    run("llama-start", async () => {
      await componentsStart(kernel, { component: "llama", config });
      setMessage(t("panel.models.runtime.startRequested"));
    });
  }, [ctxInput, gpuInput, isReadonly, kernel, llamaComponent, llamaModel, portInput, run, t]);

  const handleStartSd = useCallback((): void => {
    if (isReadonly) return;
    setError(null);
    if (sdModel === "") {
      setError({
        code: "runtimes/no-model",
        message: t("panel.models.runtime.noModelPicked"),
        known: null,
      });
      return;
    }
    const config: JsonObject = { modelPath: sdModel };
    if (sdComponent?.path !== null && sdComponent?.path !== undefined) {
      config["serverPath"] = sdComponent.path;
    }
    run("sd-start", async () => {
      await componentsStart(kernel, { component: "sdcpp", config });
      setMessage(t("panel.models.runtime.startRequested"));
    });
  }, [isReadonly, kernel, run, sdComponent, sdModel, t]);

  const handleFix = useCallback((_known: KnownErrorCode): void => undefined, []);

  if (loader.loading && data === null) {
    return (
      <div className={css.body} data-testid="models-tab-runtime">
        <LoadingBlock t={t} />
      </div>
    );
  }

  const renderComponentStatus = (
    label: string,
    comp: ComponentStatus | undefined,
    testId: string
  ): ReactNode => (
    <div className={css.cardRow} data-testid={testId}>
      <h4 className={css.cardName}>{label}</h4>
      <span className={css.badge} data-tone={comp?.installed === true ? "ok" : "warn"}>
        {comp?.installed === true
          ? t("panel.models.runtime.installed")
          : comp === undefined
            ? t("panel.models.runtime.unknown")
            : t("panel.models.runtime.notInstalled")}
      </span>
      {comp?.bundled === true && (
        <span className={css.badge}>{t("panel.models.runtime.bundled")}</span>
      )}
      {comp?.path !== null && comp?.path !== undefined && (
        <span className={css.hint}>{t("panel.models.runtime.path", { path: comp.path })}</span>
      )}
      {comp !== undefined && comp.bytes > 0 && (
        <span className={css.hint}>
          {t("panel.models.runtime.bytes", { bytes: formatBytes(comp.bytes) })}
        </span>
      )}
    </div>
  );

  return (
    <div className={css.body} data-testid="models-tab-runtime">
      <p className={css.hint}>{t("panel.models.runtime.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="models-runtime-message"
        >
          <span>{message}</span>
        </div>
      )}

      <section className={css.section} data-testid="models-runtime-llama">
        <h3 className={css.sectionTitle}>{t("panel.models.runtime.comp.llama")}</h3>
        {renderComponentStatus(
          t("panel.models.runtime.comp.llama"),
          llamaComponent,
          "models-runtime-llama-status"
        )}
        <div className={css.cardRow}>
          <span
            className={css.badge}
            data-tone={data?.llama.running === true ? "ok" : undefined}
            data-testid="models-llama-proc"
          >
            {data?.llama.running === true
              ? data.llama.port !== null
                ? t("panel.models.runtime.running", { port: data.llama.port })
                : t("panel.models.runtime.runningNoPort")
              : t("panel.models.runtime.stopped")}
          </span>
          {data?.llama.error !== null && data?.llama.error !== undefined && (
            <span className={css.hint}>{data.llama.error}</span>
          )}
        </div>
        <p className={css.text} data-testid="models-llama-picked">
          {llamaModel === ""
            ? t("panel.models.runtime.noModelPicked")
            : t("panel.models.runtime.modelPicked", { path: llamaModel })}
        </p>
        <div className={css.row}>
          <Button
            size="sm"
            variant="outline"
            data-testid="models-llama-pick"
            disabled={isReadonly}
            onClick={() => {
              pickModel("llama");
            }}
          >
            {t("panel.models.runtime.pickLlamaModel")}
          </Button>
          <Input
            aria-label={t("panel.models.runtime.ctxSize")}
            placeholder={t("panel.models.runtime.ctxSize")}
            data-testid="models-llama-ctx"
            value={ctxInput}
            disabled={isReadonly}
            onChange={(e) => {
              setCtxInput(e.target.value);
            }}
          />
          <Input
            aria-label={t("panel.models.runtime.gpuLayers")}
            placeholder={t("panel.models.runtime.gpuLayers")}
            data-testid="models-llama-gpu"
            value={gpuInput}
            disabled={isReadonly}
            onChange={(e) => {
              setGpuInput(e.target.value);
            }}
          />
        </div>
        <div className={css.row}>
          <Input
            aria-label={t("panel.models.runtime.llamaPort")}
            placeholder={t("panel.models.runtime.llamaPort")}
            data-testid="models-llama-port"
            inputMode="numeric"
            value={portInput}
            disabled={isReadonly}
            onChange={(e) => {
              setPortInputEdit(e.target.value);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            data-testid="models-llama-save-port"
            disabled={isReadonly || busy !== ""}
            onClick={handleSavePort}
          >
            {t("panel.models.runtime.savePort")}
          </Button>
          <span className={css.hint}>{t("panel.models.runtime.portHint")}</span>
        </div>
        <div className={css.actions}>
          <Button
            size="sm"
            variant="primary"
            data-testid="models-llama-start"
            disabled={isReadonly || busy !== ""}
            onClick={handleStartLlama}
          >
            {busy === "llama-start"
              ? t("panel.models.runtime.starting")
              : t("panel.models.runtime.start")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="models-llama-stop"
            disabled={isReadonly || busy !== "" || data?.llama.running !== true}
            onClick={() => {
              run("llama-stop", async () => {
                await componentsStop(kernel, "llama");
              });
            }}
          >
            {t("panel.models.runtime.stop")}
          </Button>
        </div>
      </section>

      <section className={css.section} data-testid="models-runtime-sdcpp">
        <h3 className={css.sectionTitle}>{t("panel.models.runtime.comp.sdcpp")}</h3>
        {renderComponentStatus(
          t("panel.models.runtime.comp.sdcpp"),
          sdComponent,
          "models-runtime-sdcpp-status"
        )}
        <span
          className={css.badge}
          data-tone={data?.sd.running === true ? "ok" : undefined}
          data-testid="models-sd-proc"
        >
          {data?.sd.running === true
            ? data.sd.port !== null
              ? t("panel.models.runtime.running", { port: data.sd.port })
              : t("panel.models.runtime.runningNoPort")
            : t("panel.models.runtime.stopped")}
        </span>
        <p className={css.text} data-testid="models-sd-picked">
          {sdModel === ""
            ? t("panel.models.runtime.noModelPicked")
            : t("panel.models.runtime.modelPicked", { path: sdModel })}
        </p>
        <div className={css.actions}>
          <Button
            size="sm"
            variant="outline"
            data-testid="models-sd-pick"
            disabled={isReadonly}
            onClick={() => {
              pickModel("sdcpp");
            }}
          >
            {t("panel.models.runtime.pickSdModel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="models-sd-start"
            disabled={isReadonly || busy !== ""}
            onClick={handleStartSd}
          >
            {busy === "sd-start"
              ? t("panel.models.runtime.starting")
              : t("panel.models.runtime.start")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="models-sd-stop"
            disabled={isReadonly || busy !== "" || data?.sd.running !== true}
            onClick={() => {
              run("sd-stop", async () => {
                await componentsStop(kernel, "sdcpp");
              });
            }}
          >
            {t("panel.models.runtime.stop")}
          </Button>
        </div>
      </section>

      <section className={css.section} data-testid="models-runtime-whisper">
        <h3 className={css.sectionTitle}>{t("panel.models.runtime.comp.whisper")}</h3>
        {renderComponentStatus(
          t("panel.models.runtime.comp.whisper"),
          whisperComponent,
          "models-runtime-whisper-status"
        )}
        <div className={css.cardRow}>
          <span className={css.hint}>{t("panel.models.runtime.whisperModel")}：</span>
          <span
            className={css.badge}
            data-tone={
              data?.whisperModel === null
                ? undefined
                : data?.whisperModel.present === true
                  ? "ok"
                  : "warn"
            }
            data-testid="models-whisper-model"
          >
            {data?.whisperModel === null
              ? t("panel.models.runtime.unknown")
              : data?.whisperModel.present === true
                ? t("panel.models.runtime.whisperPresent")
                : t("panel.models.runtime.whisperAbsent")}
          </span>
          {data?.whisperModel !== null &&
            data?.whisperModel !== undefined &&
            data.whisperModel.path !== "" && (
              <span className={css.hint}>{data.whisperModel.path}</span>
            )}
        </div>
        <div className={css.actions}>
          {(["tiny", "base", "small"] as const).map((size) => (
            <Button
              key={size}
              size="sm"
              variant="outline"
              data-testid={`models-whisper-download-${size}`}
              disabled={isReadonly || busy !== ""}
              onClick={() => {
                run(`whisper-${size}`, async () => {
                  await host.components.whisperDownloadModel(size);
                  setMessage(t("panel.models.runtime.whisperDownloadRequested", { size }));
                });
              }}
            >
              {t(`panel.models.runtime.whisperDownload.${size}`)}
            </Button>
          ))}
        </div>
      </section>

      <section className={css.section} data-testid="models-runtime-ocr">
        <h3 className={css.sectionTitle}>{t("panel.models.runtime.comp.ocr-data")}</h3>
        {renderComponentStatus(
          t("panel.models.runtime.comp.ocr-data"),
          ocrComponent,
          "models-runtime-ocr-status"
        )}
        <div className={css.actions}>
          <Button
            size="sm"
            variant="outline"
            data-testid="models-ocr-ensure"
            disabled={isReadonly || busy !== ""}
            onClick={() => {
              run("ocr", async () => {
                await host.components.ensureOcrData();
                setMessage(t("panel.models.runtime.ocrRequested"));
              });
            }}
          >
            {t("panel.models.runtime.ensureOcr")}
          </Button>
        </div>
      </section>

      <section className={css.section} data-testid="models-runtime-providers">
        <h3 className={css.sectionTitle}>{t("panel.models.runtime.kernelProviders")}</h3>
        {data !== null && data.providers.length === 0 ? (
          <p className={css.hint} data-testid="models-kernel-providers-empty">
            {t("panel.models.runtime.kernelProvidersEmpty")}
          </p>
        ) : (
          <ul className={css.list} data-testid="models-kernel-providers">
            {(data?.providers ?? []).map((p) => (
              <li key={p.id} className={css.listItem}>
                <span className={css.listMain}>
                  <span className={css.text}>{p.name}</span>
                  <span className={css.hint}>{p.id}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

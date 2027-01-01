// panels/translate/index.tsx — 翻译面板（W7-C；PanelModule 默认导出 PanelProps 组件）。
// 双栏工作区：原文 / 译文并排；引擎与配置全部经内核 `translate` ns（listEngines / getConfig / saveConfig /
// translate / probeLocal，docs/kernel-namespaces.md §translate）；分块、并发与重试在 sidecar kernel-translate 内完成，
// 这里通过 lib/translate.ts 的接线函数调用。外部能力只经 props.host（clipboard）与壳 uiServices（toast）。

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check, Copy, Languages, Plus, RefreshCw, Sparkles } from "lucide-react";
import { Button } from "@/ui/primitives/Button";
import { Input } from "@/ui/primitives/Input";
import { ErrorState, LoadingState } from "@/ui/kit";
import { uiServices } from "@/shell/ui-services";
import {
  TRANSLATE_LANGS,
  byteLength,
  charCount,
  fetchTranslateConfig,
  fetchTranslateEngines,
  isSupportedLang,
  probeLocalModels,
  saveTranslateConfig,
  suggestTarget,
  translateText,
  DEFAULT_TARGET_LANG,
  type TranslateCatalog,
  type TranslateConfig,
  type TranslateConfigSnapshot,
  type TranslateKeys,
  type TranslateResult,
} from "@/lib/translate";
import type { PanelProps } from "../types";
import { useTranslateT, type TranslateFn } from "./i18n";
import css from "./TranslatePanel.module.css";

/** 内置 5 个引擎的展示名 key（字面量，供 scripts/audit.mjs 的 i18n 引用/未用统计识别）。 */
const ENGINE_LABEL_KEYS: Record<string, string> = {
  google: "panels.translate.engine.google",
  deepl: "panels.translate.engine.deepl",
  libre: "panels.translate.engine.libre",
  local: "panels.translate.engine.local",
  auxiliary: "panels.translate.engine.auxiliary",
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCode(err: unknown): string {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

function useEngineLabel(t: TranslateFn): (id: string, catalog: TranslateCatalog | null) => string {
  return (id, catalog) => {
    const key = ENGINE_LABEL_KEYS[id];
    if (key !== undefined) return t(key);
    return catalog?.engines.find((engine) => engine.id === id)?.name ?? id;
  };
}

interface LastMeta {
  engine: string;
  chunks: number;
  elapsedMs: number;
  proxyIgnored: boolean;
  route?: { provider: string; model: string };
}

export default function TranslatePanel(props: PanelProps): ReactNode {
  const { params, navigate, host, kernel, i18n } = props;
  const t = useTranslateT(i18n);
  const engineLabel = useEngineLabel(t);

  const [reloadKey, setReloadKey] = useState(0);
  const [phase, setPhase] = useState<"loading" | "error" | "ready">("loading");
  const [loadError, setLoadError] = useState("");
  const [catalog, setCatalog] = useState<TranslateCatalog | null>(null);
  const [config, setConfig] = useState<TranslateConfig | null>(null);
  const [keys, setKeys] = useState<TranslateKeys>({
    deepl_key: { configured: false },
    translate_local_key: { configured: false },
  });

  const [target, setTarget] = useState<string>(() => {
    const fromParam = params.get("to");
    return fromParam !== null && isSupportedLang(fromParam) ? fromParam : DEFAULT_TARGET_LANG;
  });
  const targetTouchedRef = useRef(params.get("to") !== null);
  const [src, setSrc] = useState(() => params.get("text") ?? "");
  const [out, setOut] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ message: string; code: string } | null>(null);
  const [meta, setMeta] = useState<LastMeta | null>(null);
  const [copied, setCopied] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const seqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 加载引擎清单 + 当前配置（错误 → 错误态 + 重试）。
  // 初始态即 loading；重试由按钮在事件处理里切回 loading 再递增 reloadKey，effect 内只在回调里 setState。
  useEffect(() => {
    let alive = true;
    Promise.all([fetchTranslateEngines(kernel), fetchTranslateConfig(kernel)])
      .then(([cat, snap]) => {
        if (!alive) return;
        setCatalog(cat);
        setConfig(snap.config);
        setKeys(snap.keys);
        setPhase("ready");
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setLoadError(errorText(e));
        setPhase("error");
      });
    return () => {
      alive = false;
    };
  }, [kernel, reloadKey]);

  // 卸载：丢弃在途响应的回写，清理复制提示计时器
  useEffect(
    () => () => {
      seqRef.current += 1;
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    },
    []
  );

  const handleEngineChange = useCallback(
    (next: string) => {
      const prev = config;
      if (prev === null || next === prev.engine) return;
      setErr(null);
      setConfig({ ...prev, engine: next });
      saveTranslateConfig(kernel, { patch: { engine: next } })
        .then((snap) => {
          setConfig(snap.config);
          setKeys(snap.keys);
          uiServices.toast(
            "success",
            t("panels.translate.engineSwitched", { engine: engineLabel(next, catalog) })
          );
        })
        .catch((e: unknown) => {
          setConfig(prev);
          uiServices.toast(
            "error",
            t("panels.translate.engineSwitchFailed", { message: errorText(e) })
          );
        });
    },
    [config, kernel, t, engineLabel, catalog]
  );

  const onSourceChange = (value: string) => {
    setSrc(value);
    if (!targetTouchedRef.current) {
      const suggested = suggestTarget(value);
      if (suggested !== target) setTarget(suggested);
    }
  };

  const doTranslate = useCallback(() => {
    const text = src.trim();
    if (text === "" || busy || config === null) return;
    const seq = ++seqRef.current;
    setBusy(true);
    setErr(null);
    setMeta(null);
    setOut("");
    translateText(kernel, { text: src, targetLang: target, engine: config.engine })
      .then((res: TranslateResult) => {
        if (seq !== seqRef.current) return;
        setOut(res.text);
        const next: LastMeta = {
          engine: res.engine,
          chunks: res.chunks,
          elapsedMs: res.elapsedMs,
          proxyIgnored: res.proxyIgnored,
        };
        if (res.route !== undefined) next.route = res.route;
        setMeta(next);
      })
      .catch((e: unknown) => {
        if (seq !== seqRef.current) return;
        setErr({ message: errorText(e), code: errorCode(e) });
      })
      .finally(() => {
        if (seq === seqRef.current) setBusy(false);
      });
  }, [src, busy, config, target, kernel]);

  const onSourceKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      doTranslate();
    }
  };

  const copyOut = () => {
    if (out === "") return;
    host.clipboard
      .writeText(out)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopied(false);
        }, 1500);
      })
      .catch(() => {
        uiServices.toast("error", t("panels.translate.copyFailed"));
      });
  };

  const replaceSource = () => {
    if (out === "") return;
    setSrc(out);
  };

  const appendSource = () => {
    if (out === "") return;
    setSrc(src.trim() !== "" ? `${src}\n${out}` : out);
  };

  const clearAll = () => {
    seqRef.current += 1;
    setSrc("");
    setOut("");
    setErr(null);
    setMeta(null);
    setBusy(false);
  };

  return (
    <section className={css.root} data-testid="panel-translate" data-panel-id="translate">
      <header className={css.header}>
        <div className={css.heading}>
          <h1 className={css.title}>
            <Languages size={18} aria-hidden="true" />
            {t("panels.translate.title")}
          </h1>
          <p className={css.subtitle}>{t("panels.translate.subtitle")}</p>
        </div>
        {phase === "ready" && catalog !== null && config !== null && (
          <div className={css.toolbar}>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panels.translate.engineLabel")}</span>
              <select
                className={css.select}
                aria-label={t("panels.translate.engineLabel")}
                data-testid="translate-engine"
                value={config.engine}
                onChange={(event) => {
                  handleEngineChange(event.target.value);
                }}
              >
                {catalog.engines.map((item) => (
                  <option key={item.id} value={item.id}>
                    {engineLabel(item.id, catalog)}
                  </option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panels.translate.targetLabel")}</span>
              <select
                className={css.select}
                aria-label={t("panels.translate.targetLabel")}
                data-testid="translate-target"
                value={target}
                onChange={(event) => {
                  targetTouchedRef.current = true;
                  setTarget(event.target.value);
                }}
              >
                {TRANSLATE_LANGS.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="ghost"
              size="sm"
              data-testid="translate-toggle-settings"
              aria-expanded={settingsOpen}
              onClick={() => {
                setSettingsOpen((open) => !open);
              }}
            >
              {settingsOpen
                ? t("panels.translate.settings.hide")
                : t("panels.translate.settings.show")}
            </Button>
          </div>
        )}
      </header>

      {phase === "loading" && (
        <div className={css.center}>
          <LoadingState label={t("panels.translate.loading")} testId="translate-loading" />
        </div>
      )}

      {phase === "error" && (
        <div className={css.center}>
          <ErrorState
            title={t("panels.translate.loadFailed")}
            message={loadError}
            testId="translate-load-error"
            actions={
              <Button
                variant="outline"
                icon={<RefreshCw size={14} aria-hidden="true" />}
                data-testid="translate-retry"
                onClick={() => {
                  setPhase("loading");
                  setLoadError("");
                  setReloadKey((n) => n + 1);
                }}
              >
                {t("panels.translate.retry")}
              </Button>
            }
          />
        </div>
      )}

      {phase === "ready" && config !== null && catalog !== null && (
        <div className={css.body}>
          {settingsOpen && (
            <EngineSettings
              key={config.engine}
              engine={config.engine}
              config={config}
              keys={keys}
              kernel={kernel}
              t={t}
              navigate={navigate}
              onSnapshot={(snap) => {
                setConfig(snap.config);
                setKeys(snap.keys);
              }}
            />
          )}

          <div className={css.workspace}>
            <div className={css.pane}>
              <div className={css.paneHead}>
                <span className={css.paneLabel}>{t("panels.translate.srcLabel")}</span>
                <span className={css.paneMeta} data-testid="translate-input-stats">
                  {t("panels.translate.inputStats", {
                    chars: charCount(src),
                    bytes: byteLength(src),
                  })}
                </span>
              </div>
              <textarea
                className={css.textarea}
                aria-label={t("panels.translate.srcLabel")}
                data-testid="translate-source"
                placeholder={t("panels.translate.srcPlaceholder")}
                value={src}
                spellCheck={false}
                onChange={(event) => {
                  onSourceChange(event.target.value);
                }}
                onKeyDown={onSourceKeyDown}
              />
            </div>
            <div className={css.pane}>
              <div className={css.paneHead}>
                <span className={css.paneLabel}>{t("panels.translate.outLabel")}</span>
                {busy && (
                  <span className={css.paneBadge} data-testid="translate-busy">
                    {t("panels.translate.translating")}
                  </span>
                )}
              </div>
              <textarea
                className={css.textareaOut}
                aria-label={t("panels.translate.outLabel")}
                data-testid="translate-output"
                placeholder={t("panels.translate.outPlaceholder")}
                value={out}
                readOnly
                spellCheck={false}
              />
            </div>
          </div>

          {meta !== null && (
            <div className={css.metaRow} data-testid="translate-meta">
              <span className={css.metaChip}>{engineLabel(meta.engine, catalog)}</span>
              <span className={css.metaChip}>
                {t("panels.translate.metaChunks", { n: meta.chunks })}
              </span>
              <span className={css.metaChip}>
                {t("panels.translate.metaElapsed", { ms: Math.max(0, Math.round(meta.elapsedMs)) })}
              </span>
              {meta.route !== undefined && (
                <span className={css.metaChip} data-testid="translate-meta-route">
                  {t("panels.translate.metaRoute", {
                    provider: meta.route.provider,
                    model: meta.route.model,
                  })}
                </span>
              )}
              {meta.proxyIgnored && (
                <span className={css.metaWarn} data-testid="translate-proxy-ignored">
                  {t("panels.translate.proxyIgnored")}
                </span>
              )}
            </div>
          )}

          {err !== null && (
            <div className={css.alert} role="alert" data-testid="translate-error">
              <strong className={css.alertTitle}>{t("panels.translate.errorTitle")}</strong>
              {err.code !== "" && <code className={css.alertCode}>{err.code}</code>}
              <span className={css.alertMessage}>{err.message}</span>
            </div>
          )}

          <div className={css.actions}>
            <Button
              variant="primary"
              icon={<Sparkles size={14} aria-hidden="true" />}
              data-testid="translate-submit"
              disabled={src.trim() === "" || busy}
              onClick={doTranslate}
            >
              {busy ? t("panels.translate.translating") : t("panels.translate.translateButton")}
            </Button>
            <span className={css.hint}>{t("panels.translate.shortcutHint")}</span>
            <span className={css.spacer} />
            <Button
              variant="ghost"
              size="sm"
              icon={
                copied ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )
              }
              data-testid="translate-copy"
              disabled={out === ""}
              onClick={copyOut}
            >
              {copied ? t("panels.translate.copied") : t("panels.translate.copy")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="translate-replace"
              disabled={out === ""}
              onClick={replaceSource}
            >
              {t("panels.translate.replaceSource")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<Plus size={14} aria-hidden="true" />}
              data-testid="translate-append"
              disabled={out === ""}
              onClick={appendSource}
            >
              {t("panels.translate.appendSource")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="translate-clear"
              disabled={src === "" && out === "" && err === null}
              onClick={clearAll}
            >
              {t("panels.translate.clear")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

// ── 引擎设置（折叠区；按当前引擎只显示相关字段） ────────────────────────────

interface EngineSettingsProps {
  engine: string;
  config: TranslateConfig;
  keys: TranslateKeys;
  kernel: PanelProps["kernel"];
  t: TranslateFn;
  navigate: PanelProps["navigate"];
  onSnapshot: (snap: TranslateConfigSnapshot) => void;
}

function EngineSettings(props: EngineSettingsProps): ReactNode {
  const { engine, config, keys, kernel, t, navigate, onSnapshot } = props;
  const [deeplKey, setDeeplKey] = useState("");
  const [libreUrl, setLibreUrl] = useState(config.libreUrl);
  const [localBaseUrl, setLocalBaseUrl] = useState(config.localBaseUrl);
  const [localModel, setLocalModel] = useState(config.localModel);
  const [busy, setBusy] = useState<"key" | "clear" | "libre" | "local" | "probe" | null>(null);
  const [probeModels, setProbeModels] = useState<string[] | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "ok"; text: string } | null>(null);

  const run = (kind: NonNullable<typeof busy>, task: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(kind);
    setMessage(null);
    task()
      .catch((e: unknown) => {
        setMessage({
          kind: "error",
          text: t("panels.translate.cfg.saveFailed", { message: errorText(e) }),
        });
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const saveDeepLKey = () => {
    const value = deeplKey.trim();
    if (value === "") return;
    run("key", async () => {
      const snap = await saveTranslateConfig(kernel, { keys: { deepl_key: value } });
      onSnapshot(snap);
      setDeeplKey("");
      setMessage({ kind: "ok", text: t("panels.translate.cfg.saved") });
      uiServices.toast("success", t("panels.translate.cfg.saved"));
    });
  };

  const clearDeepLKey = () => {
    run("clear", async () => {
      const snap = await saveTranslateConfig(kernel, { keys: { deepl_key: null } });
      onSnapshot(snap);
      setMessage({ kind: "ok", text: t("panels.translate.cfg.saved") });
    });
  };

  const saveLibre = () => {
    run("libre", async () => {
      const snap = await saveTranslateConfig(kernel, { patch: { libreUrl: libreUrl.trim() } });
      onSnapshot(snap);
      setMessage({ kind: "ok", text: t("panels.translate.cfg.saved") });
      uiServices.toast("success", t("panels.translate.cfg.saved"));
    });
  };

  const saveLocal = () => {
    run("local", async () => {
      const snap = await saveTranslateConfig(kernel, {
        patch: { localBaseUrl: localBaseUrl.trim(), localModel: localModel.trim() },
      });
      onSnapshot(snap);
      setMessage({ kind: "ok", text: t("panels.translate.cfg.saved") });
      uiServices.toast("success", t("panels.translate.cfg.saved"));
    });
  };

  const probe = () => {
    run("probe", async () => {
      const draft = localBaseUrl.trim();
      const result = await probeLocalModels(kernel, draft === "" ? {} : { baseUrl: draft });
      setProbeModels(result.models);
      if (result.models.length === 0) {
        setMessage({ kind: "error", text: t("panels.translate.cfg.modelsEmpty") });
      } else {
        setMessage({
          kind: "ok",
          text: t("panels.translate.cfg.modelsFetched", { n: result.models.length }),
        });
      }
    });
  };

  const deeplState = keys.deepl_key;
  const deeplStatusText = deeplState.configured
    ? deeplState.masked !== undefined && deeplState.masked !== ""
      ? t("panels.translate.cfg.keyConfigured", { masked: deeplState.masked })
      : t("panels.translate.cfg.keyConfiguredNoMask")
    : t("panels.translate.cfg.keyMissing");

  return (
    <section
      className={css.settingsBox}
      data-testid="translate-engine-settings"
      data-engine={engine}
    >
      {engine === "google" && (
        <p className={css.settingsInfo}>{t("panels.translate.cfg.googleInfo")}</p>
      )}

      {engine === "deepl" && (
        <div className={css.settingsRow}>
          <label className={css.fieldGrow}>
            <span className={css.fieldLabel}>
              {t("panels.translate.cfg.deeplKey")} ·{" "}
              <span
                className={deeplState.configured ? css.statusOk : css.statusMuted}
                data-testid="translate-deepl-status"
              >
                {deeplStatusText}
              </span>
            </span>
            <Input
              type="password"
              autoComplete="off"
              aria-label={t("panels.translate.cfg.deeplKey")}
              data-testid="translate-deepl-key"
              placeholder={t("panels.translate.cfg.keyPlaceholder")}
              value={deeplKey}
              onChange={(event) => {
                setDeeplKey(event.target.value);
              }}
            />
          </label>
          <Button
            variant="outline"
            size="sm"
            data-testid="translate-deepl-save"
            disabled={deeplKey.trim() === "" || busy !== null}
            onClick={saveDeepLKey}
          >
            {t("panels.translate.cfg.saveKey")}
          </Button>
          {deeplState.configured && (
            <Button
              variant="ghost"
              size="sm"
              data-testid="translate-deepl-clear"
              disabled={busy !== null}
              onClick={clearDeepLKey}
            >
              {t("panels.translate.cfg.clearKey")}
            </Button>
          )}
        </div>
      )}

      {engine === "libre" && (
        <div className={css.settingsRow}>
          <label className={css.fieldGrow}>
            <span className={css.fieldLabel}>{t("panels.translate.cfg.libreUrl")}</span>
            <Input
              aria-label={t("panels.translate.cfg.libreUrl")}
              data-testid="translate-libre-url"
              placeholder={t("panels.translate.cfg.libreUrlPlaceholder")}
              autoComplete="off"
              value={libreUrl}
              onChange={(event) => {
                setLibreUrl(event.target.value);
              }}
            />
          </label>
          <Button
            variant="outline"
            size="sm"
            data-testid="translate-libre-save"
            disabled={busy !== null}
            onClick={saveLibre}
          >
            {t("panels.translate.cfg.save")}
          </Button>
        </div>
      )}

      {engine === "local" && (
        <div className={css.settingsColumn}>
          <div className={css.settingsRow}>
            <label className={css.fieldGrow}>
              <span className={css.fieldLabel}>{t("panels.translate.cfg.localBaseUrl")}</span>
              <Input
                aria-label={t("panels.translate.cfg.localBaseUrl")}
                data-testid="translate-local-url"
                placeholder={t("panels.translate.cfg.localBaseUrlPlaceholder")}
                autoComplete="off"
                value={localBaseUrl}
                onChange={(event) => {
                  setLocalBaseUrl(event.target.value);
                }}
              />
            </label>
            <label className={css.fieldGrow}>
              <span className={css.fieldLabel}>{t("panels.translate.cfg.localModel")}</span>
              <Input
                aria-label={t("panels.translate.cfg.localModel")}
                data-testid="translate-local-model"
                placeholder={t("panels.translate.cfg.localModelPlaceholder")}
                autoComplete="off"
                value={localModel}
                onChange={(event) => {
                  setLocalModel(event.target.value);
                }}
              />
            </label>
            <Button
              variant="outline"
              size="sm"
              data-testid="translate-local-probe"
              disabled={busy !== null}
              onClick={probe}
            >
              {busy === "probe"
                ? t("panels.translate.cfg.fetching")
                : t("panels.translate.cfg.fetchModels")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              data-testid="translate-local-save"
              disabled={busy !== null}
              onClick={saveLocal}
            >
              {t("panels.translate.cfg.save")}
            </Button>
          </div>
          {probeModels !== null && probeModels.length > 0 && (
            <div className={css.modelChips} data-testid="translate-local-models">
              {probeModels.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={css.modelChip}
                  onClick={() => {
                    setLocalModel(name);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {engine === "auxiliary" && (
        <div className={css.settingsRow}>
          <p className={css.settingsInfo}>{t("panels.translate.cfg.auxiliaryInfo")}</p>
          <Button
            variant="outline"
            size="sm"
            data-testid="translate-open-models"
            onClick={() => {
              navigate("#/models");
            }}
          >
            {t("panels.translate.cfg.openModels")}
          </Button>
        </div>
      )}

      {message !== null && (
        <p
          className={message.kind === "error" ? css.settingsError : css.settingsOk}
          role={message.kind === "error" ? "alert" : "status"}
          data-testid="translate-settings-message"
        >
          {message.text}
        </p>
      )}
    </section>
  );
}

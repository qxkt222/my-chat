// panels/settings/VoicePage.tsx — 语音页：Whisper 本地转写模型状态/下载（host.components.whisper*）与
// Windows SAPI 朗读试听（host.voice.ttsSpeak）。宿主未提供能力时降级显示（提示不可用，不崩）。
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button, Input } from "@/ui/primitives";
import type { PanelHostApi } from "@/host/types";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface VoicePageProps {
  host: PanelHostApi;
  t: SettingsT;
}

interface WhisperStatusView {
  present: boolean;
  path: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseWhisper(raw: unknown): WhisperStatusView {
  const r = asRecord(raw);
  const path =
    typeof r["modelPath"] === "string"
      ? r["modelPath"]
      : typeof r["model_path"] === "string"
        ? r["model_path"]
        : "";
  return {
    present: r["modelPresent"] === true || r["model_present"] === true || r["installed"] === true,
    path,
  };
}

export function VoicePage({ host, t }: VoicePageProps): ReactNode {
  const [whisper, setWhisper] = useState<WhisperStatusView | null>(null);
  const [unavailable, setUnavailable] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [ttsText, setTtsText] = useState("你好，my-chat");
  const [rate, setRate] = useState("0");
  const [volume, setVolume] = useState("100");

  const refreshWhisper = useCallback(async (): Promise<void> => {
    try {
      setWhisper(parseWhisper(await host.components.whisperStatus()));
      setUnavailable("");
    } catch (err) {
      setWhisper(null);
      setUnavailable(errorText(err));
    }
  }, [host]);

  useEffect(() => {
    let cancelled = false;
    host.components.whisperStatus().then(
      (raw) => {
        if (cancelled) return;
        setWhisper(parseWhisper(raw));
        setUnavailable("");
      },
      (err: unknown) => {
        if (cancelled) return;
        setWhisper(null);
        setUnavailable(errorText(err));
      }
    );
    return () => {
      cancelled = true;
    };
  }, [host]);

  const download = useCallback(
    (size: "tiny" | "base" | "small"): void => {
      setBusy(`download-${size}`);
      setMessage("");
      void (async () => {
        try {
          await host.components.whisperDownloadModel(size);
          setMessage(t("panel.settings.voice.downloadStarted", { size }));
          await refreshWhisper();
        } catch (err) {
          setUnavailable(errorText(err));
        } finally {
          setBusy("");
        }
      })();
    },
    [host, refreshWhisper, t]
  );

  const cancel = useCallback((): void => {
    setBusy("cancel");
    void (async () => {
      try {
        await host.components.whisperCancel();
      } catch (err) {
        setUnavailable(errorText(err));
      } finally {
        setBusy("");
      }
    })();
  }, [host]);

  const speak = useCallback((): void => {
    const text = ttsText.trim();
    if (text === "") return;
    setBusy("tts");
    setMessage("");
    const rateNum = Number(rate);
    const volumeNum = Number(volume);
    const opts: { rate?: number; volume?: number } = {};
    if (Number.isFinite(rateNum) && rate.trim() !== "")
      opts.rate = Math.max(-10, Math.min(10, Math.round(rateNum)));
    if (Number.isFinite(volumeNum) && volume.trim() !== "") {
      opts.volume = Math.max(0, Math.min(100, Math.round(volumeNum)));
    }
    void (async () => {
      try {
        await host.voice.ttsSpeak(text, opts);
      } catch (err) {
        setUnavailable(errorText(err));
      } finally {
        setBusy("");
      }
    })();
  }, [host, rate, ttsText, volume]);

  return (
    <div className={css.body} data-testid="settings-page-voice">
      <p className={css.hint}>{t("panel.settings.voice.desc")}</p>
      {unavailable !== "" && (
        <div
          className={css.notice}
          data-kind="warn"
          role="status"
          data-testid="settings-voice-unavailable"
        >
          <span>{t("panel.settings.voice.unavailable", { message: unavailable })}</span>
        </div>
      )}
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="settings-voice-message"
        >
          <span>{message}</span>
        </div>
      )}

      <section className={css.section} data-testid="settings-voice-whisper">
        <h3 className={css.sectionTitle}>{t("panel.settings.voice.whisperTitle")}</h3>
        <p className={css.text}>
          {t("panel.settings.voice.whisperModel")}：
          <span
            className={css.badge}
            data-tone={whisper === null ? undefined : whisper.present ? "ok" : "warn"}
            data-testid="settings-voice-whisper-status"
          >
            {whisper === null
              ? t("panel.settings.voice.whisperUnknown")
              : whisper.present
                ? t("panel.settings.voice.whisperPresent")
                : t("panel.settings.voice.whisperAbsent")}
          </span>
        </p>
        {whisper !== null && whisper.path !== "" && (
          <p className={css.hint} data-testid="settings-voice-whisper-path">
            {whisper.path}
          </p>
        )}
        <div className={css.actions}>
          {(["tiny", "base", "small"] as const).map((size) => (
            <Button
              key={size}
              size="sm"
              variant="outline"
              data-testid={`settings-voice-download-${size}`}
              disabled={busy !== ""}
              onClick={() => {
                download(size);
              }}
            >
              {t(`panel.settings.voice.download.${size}`)}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            data-testid="settings-voice-cancel"
            disabled={busy === ""}
            onClick={cancel}
          >
            {t("panel.settings.voice.cancelDownload")}
          </Button>
        </div>
      </section>

      <section className={css.section} data-testid="settings-voice-tts">
        <h3 className={css.sectionTitle}>{t("panel.settings.voice.ttsTitle")}</h3>
        <div className={css.formGrid}>
          <div className={css.fieldWide}>
            <label className={css.label} htmlFor="settings-voice-tts-text">
              {t("panel.settings.voice.ttsText")}
            </label>
            <Input
              id="settings-voice-tts-text"
              data-testid="settings-voice-tts-text"
              value={ttsText}
              onChange={(e) => {
                setTtsText(e.target.value);
              }}
            />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="settings-voice-tts-rate">
              {t("panel.settings.voice.ttsRate")}
            </label>
            <Input
              id="settings-voice-tts-rate"
              data-testid="settings-voice-tts-rate"
              inputMode="numeric"
              value={rate}
              onChange={(e) => {
                setRate(e.target.value);
              }}
            />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="settings-voice-tts-volume">
              {t("panel.settings.voice.ttsVolume")}
            </label>
            <Input
              id="settings-voice-tts-volume"
              data-testid="settings-voice-tts-volume"
              inputMode="numeric"
              value={volume}
              onChange={(e) => {
                setVolume(e.target.value);
              }}
            />
          </div>
        </div>
        <div className={css.actions}>
          <Button
            size="sm"
            variant="primary"
            data-testid="settings-voice-speak"
            disabled={busy !== "" || ttsText.trim() === ""}
            onClick={speak}
          >
            {busy === "tts" ? t("panel.settings.voice.speaking") : t("panel.settings.voice.speak")}
          </Button>
        </div>
      </section>
    </div>
  );
}

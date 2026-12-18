// components/voice/useMediaRecorder.ts — 浏览器端录音（MediaRecorder）
//
// 为什么录音放在组件层而不是 VoiceStore：
//   1. 它需要 navigator.mediaDevices / MediaRecorder 这类设备句柄，属于组件
//      生命周期，卸载时必须释放麦克风；
//   2. store 是应用级单例，把流放进去容易在面板切换后留下「幽灵录音」。
//
// WebView2（Chromium）支持 MediaRecorder；若运行环境不支持，调用方应先看
// isMediaRecorderSupported() 并给出降级提示，而不是等 getUserMedia 抛错。

import { useCallback, useEffect, useRef, useState } from "react";

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];

/** 当前环境是否具备网页录音能力。 */
export function isMediaRecorderSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.MediaRecorder === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

/** 把录音失败的底层错误翻译成用户能理解的中文原因。 */
export function describeRecorderError(err: unknown): string {
  const name =
    typeof err === "object" && err !== null && "name" in err
      ? String((err as { name?: unknown }).name)
      : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "麦克风权限被拒绝，请在系统设置中允许应用访问麦克风";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "未找到可用的麦克风设备";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "麦克风被其他程序占用，无法开始录音";
  }
  if (err instanceof Error && err.message) return err.message;
  return "无法开始录音，请检查麦克风连接与系统权限";
}

function pickMimeType(): string {
  if (typeof window === "undefined" || typeof window.MediaRecorder !== "function") return "";
  const supported = window.MediaRecorder.isTypeSupported;
  if (typeof supported !== "function") return "";
  return MIME_CANDIDATES.find((mime) => supported.call(window.MediaRecorder, mime)) ?? "";
}

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => {
    track.stop();
  });
}

export interface MediaRecorderControls {
  /** 录音已进行的秒数（每 250ms 刷新） */
  seconds: number;
  /** 环境是否支持网页录音 */
  supported: boolean;
  start: () => Promise<void>;
  /** 停止并返回音频 Blob；调用前必须已 start */
  stop: () => Promise<Blob>;
  /** 丢弃当前录音并释放麦克风 */
  cancel: () => void;
}

export function useMediaRecorder(): MediaRecorderControls {
  const [seconds, setSeconds] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);

  const cleanup = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    stopStream(streamRef.current);
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  const start = useCallback(async () => {
    if (!isMediaRecorderSupported()) {
      throw new Error("当前环境不支持网页录音（WebView2 未提供 MediaRecorder）");
    }
    if (recorderRef.current !== null) return;

    // 权限弹窗可能在 await 期间停留较久；拿到流后再建 recorder
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    streamRef.current = stream;

    const mimeType = pickMimeType();
    const recorder = mimeType
      ? new window.MediaRecorder(stream, { mimeType })
      : new window.MediaRecorder(stream);

    chunksRef.current = [];
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    });
    recorder.start();
    recorderRef.current = recorder;

    startedAtRef.current = Date.now();
    setSeconds(0);
    timerRef.current = window.setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 250);
  }, []);

  const stop = useCallback(() => {
    return new Promise<Blob>((resolve, reject) => {
      const recorder = recorderRef.current;
      if (recorder === null || recorder.state === "inactive") {
        reject(new Error("当前没有正在进行的录音"));
        return;
      }
      const mimeType = recorder.mimeType || "audio/webm";
      recorder.addEventListener(
        "stop",
        () => {
          const blob = new Blob(chunksRef.current, { type: mimeType });
          chunksRef.current = [];
          cleanup();
          setSeconds(0);
          resolve(blob);
        },
        { once: true }
      );
      try {
        recorder.stop();
      } catch (err) {
        cleanup();
        setSeconds(0);
        reject(err instanceof Error ? err : new Error("停止录音失败"));
      }
    });
  }, [cleanup]);

  const cancel = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder !== null && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // 取消是尽力而为：设备异常时仍然要释放流
      }
    }
    chunksRef.current = [];
    cleanup();
    setSeconds(0);
  }, [cleanup]);

  // 卸载时停掉录音并释放麦克风；否则离开面板后系统仍显示「正在使用麦克风」
  useEffect(() => {
    return () => {
      const recorder = recorderRef.current;
      if (recorder !== null && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // 同上：清理阶段不抛错
        }
      }
      cleanup();
    };
  }, [cleanup]);

  return { seconds, supported: isMediaRecorderSupported(), start, stop, cancel };
}

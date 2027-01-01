// shell/nowplaying/controller.ts — 壳级单例媒体播放控制器（W9-C；03 §4.5/§4.6，所有权 `src/shell/nowplaying/**`）。
// 设计：
//   · 单例 HTMLAudioElement（惰性创建，挂在 document 上；不随任何面板卸载而销毁 → 跨面板持续播放）；
//   · 队列 / 上一首·下一首 / 进度 / 音量 / 随机·循环（order | shuffle | repeat-all | repeat-one） / 睡眠定时；
//   · 经 registerNowPlayingControls 把 prev/toggle/next 注入壳条（NowPlayingBar 的按钮由它驱动）；
//   · 每次状态变化把播放态写入 shellStore.nowPlaying（NowPlayingBar 只读 store）；壳条「关闭」只把 store 置 null，
//     控制器订阅 store：外部清空 → 停止播放并清空队列（画中画视频态同时被收起）；
//   · 视频播放由面板自己的 <video> 承担：面板经 reportVideo(...) 把标题/进度/播放态上报给壳条（kind:'video'）。
// 不依赖任何面板；测试通过 resetNowPlayingControllerForTests() 重置单例，并在 jsdom 里 mock HTMLMediaElement.prototype.play/pause。

import { useShellStore, type NowPlayingState } from "../state/shellStore";
import { registerNowPlayingControls } from "../ui-services";
import {
  PLAYBACK_MODE_CYCLE,
  type LoadQueueOptions,
  type NowPlayingItem,
  type NowPlayingListener,
  type NowPlayingSnapshot,
  type PlaybackMode,
  type VideoNowPlayingState,
} from "./types";

const EMPTY_SNAPSHOT: NowPlayingSnapshot = {
  queue: [],
  index: -1,
  current: null,
  playing: false,
  positionMs: 0,
  durationMs: 0,
  volume: 1,
  mode: "order",
  sleepAt: null,
  sleepRemainingMs: null,
};

/** 构造写给 shellStore.nowPlaying 的状态（无当前项且无外部视频 → null）。 */
export function toNowPlayingState(
  snapshot: NowPlayingSnapshot,
  externalVideo: VideoNowPlayingState | null
): NowPlayingState | null {
  if (externalVideo !== null) {
    return {
      kind: "video",
      title: externalVideo.title,
      ...(externalVideo.subtitle !== undefined && externalVideo.subtitle !== ""
        ? { subtitle: externalVideo.subtitle }
        : {}),
      playing: externalVideo.playing,
      progressMs: Math.max(0, Math.round(externalVideo.progressMs)),
      durationMs: Math.max(0, Math.round(externalVideo.durationMs)),
    };
  }
  const cur = snapshot.current;
  if (cur === null) return null;
  const state: NowPlayingState = {
    kind: cur.kind,
    title: cur.title,
    playing: snapshot.playing,
    progressMs: Math.max(0, Math.round(snapshot.positionMs)),
    durationMs: Math.max(0, Math.round(snapshot.durationMs)),
  };
  if (cur.subtitle !== undefined && cur.subtitle !== "") state.subtitle = cur.subtitle;
  return state;
}

function sameNowPlaying(a: NowPlayingState | null, b: NowPlayingState | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.subtitle === b.subtitle &&
    a.playing === b.playing &&
    a.progressMs === b.progressMs &&
    a.durationMs === b.durationMs
  );
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export class NowPlayingController {
  private media: HTMLAudioElement | null = null;
  private queue: NowPlayingItem[] = [];
  private index = -1;
  private playing = false;
  private positionMs = 0;
  private durationMs = 0;
  private volume = 1;
  private mode: PlaybackMode = "order";
  private sleepAt: number | null = null;
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  private externalVideo: VideoNowPlayingState | null = null;
  private dismissedVideoId: string | null = null;
  private readonly listeners = new Set<NowPlayingListener>();
  private snapshot: NowPlayingSnapshot = EMPTY_SNAPSHOT;
  private readonly unsubStore: () => void;
  private readonly unregisterControls: (() => void) | null;
  private disposed = false;

  constructor() {
    this.unsubStore = useShellStore.subscribe((state, prev) => {
      if (state.nowPlaying === null && prev.nowPlaying !== null) this.onExternalClear();
    });
    const off = registerNowPlayingControls({
      prev: () => {
        this.prev();
      },
      toggle: () => {
        this.toggle();
      },
      next: () => {
        this.next();
      },
    });
    this.unregisterControls = off;
  }

  // ── 只读面 ───────────────────────────────────────────────────────────────

  getSnapshot = (): NowPlayingSnapshot => this.snapshot;

  subscribe = (listener: NowPlayingListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  // ── 媒体元素 ─────────────────────────────────────────────────────────────

  private ensureMedia(): HTMLAudioElement | null {
    if (this.media !== null) return this.media;
    if (typeof document === "undefined") return null;
    const el = document.createElement("audio");
    el.preload = "metadata";
    el.addEventListener("timeupdate", this.onTimeUpdate);
    el.addEventListener("durationchange", this.onDurationChange);
    el.addEventListener("loadedmetadata", this.onDurationChange);
    el.addEventListener("ended", this.onEnded);
    el.addEventListener("play", this.onPlayEvent);
    el.addEventListener("pause", this.onPauseEvent);
    el.addEventListener("error", this.onErrorEvent);
    el.volume = this.volume;
    this.media = el;
    return el;
  }

  private readonly onTimeUpdate = (): void => {
    if (this.media === null) return;
    const sec = this.media.currentTime;
    if (Number.isFinite(sec) && sec >= 0) this.positionMs = Math.round(sec * 1000);
    this.readDuration();
    this.sync();
  };

  private readonly onDurationChange = (): void => {
    this.readDuration();
    this.sync();
  };

  private readonly onPlayEvent = (): void => {
    if (!this.playing) {
      this.playing = true;
      this.sync();
    }
  };

  private readonly onPauseEvent = (): void => {
    if (this.playing) {
      this.playing = false;
      this.sync();
    }
  };

  private readonly onEnded = (): void => {
    this.handleEnded();
  };

  private readonly onErrorEvent = (): void => {
    if (this.playing) {
      this.playing = false;
      this.sync();
    }
  };

  private readDuration(): void {
    const d = this.media?.duration;
    if (d !== undefined && Number.isFinite(d) && d > 0) this.durationMs = Math.round(d * 1000);
  }

  // ── 状态同步 ─────────────────────────────────────────────────────────────

  private currentItem(): NowPlayingItem | null {
    if (this.index < 0 || this.index >= this.queue.length) return null;
    return this.queue[this.index] ?? null;
  }

  private buildSnapshot(): NowPlayingSnapshot {
    const sleepAt = this.sleepAt;
    return {
      queue: [...this.queue],
      index: this.index,
      current: this.currentItem(),
      playing: this.playing,
      positionMs: this.positionMs,
      durationMs: this.durationMs,
      volume: this.volume,
      mode: this.mode,
      sleepAt,
      sleepRemainingMs: sleepAt === null ? null : Math.max(0, sleepAt - Date.now()),
    };
  }

  private sync(): void {
    if (this.disposed) return;
    this.snapshot = this.buildSnapshot();
    const next = toNowPlayingState(this.snapshot, this.externalVideo);
    const prev = useShellStore.getState().nowPlaying;
    if (!sameNowPlaying(prev, next)) useShellStore.getState().setNowPlaying(next);
    for (const listener of [...this.listeners]) listener(this.snapshot);
  }

  /** 壳条「关闭」/外部把 nowPlaying 置 null：停止音频并清空；外部视频视为被用户收起。 */
  private onExternalClear(): void {
    if (this.externalVideo !== null) {
      this.dismissedVideoId = this.externalVideo.id;
      this.externalVideo = null;
      this.sync();
      return;
    }
    if (this.queue.length > 0 || this.index >= 0 || this.playing) {
      this.stopAudio();
      this.sync();
    }
  }

  // ── 传输控制 ─────────────────────────────────────────────────────────────

  /** 载入新队列并从 startIndex 开始（缺省自动播放）；mode/volume 不传则保持现值。 */
  loadQueue(items: readonly NowPlayingItem[], startIndex = 0, opts?: LoadQueueOptions): void {
    if (items.length === 0) {
      this.clear();
      return;
    }
    const idx = clampNumber(Math.trunc(startIndex), 0, items.length - 1);
    this.queue = [...items];
    this.index = idx;
    if (opts?.mode !== undefined) this.mode = opts.mode;
    if (opts?.volume !== undefined) this.setVolumeInternal(opts.volume);
    this.externalVideo = null;
    this.dismissedVideoId = null;
    this.loadCurrent(opts?.positionMs ?? 0, opts?.autoplay ?? true);
  }

  /** 在当前项之后插入一项（「下一首播放」）。 */
  enqueueNext(item: NowPlayingItem): void {
    if (this.queue.length === 0 || this.index < 0) {
      this.loadQueue([item], 0, { autoplay: true });
      return;
    }
    const at = Math.min(this.index + 1, this.queue.length);
    this.queue = [...this.queue.slice(0, at), item, ...this.queue.slice(at)];
    this.sync();
  }

  /** 追加到队尾。 */
  enqueue(item: NowPlayingItem): void {
    if (this.queue.length === 0 || this.index < 0) {
      this.loadQueue([item], 0, { autoplay: true });
      return;
    }
    this.queue = [...this.queue, item];
    this.sync();
  }

  /** 跳到队列指定下标并播放。 */
  jumpTo(index: number): void {
    if (index < 0 || index >= this.queue.length) return;
    this.index = Math.trunc(index);
    this.loadCurrent(0, true);
  }

  private loadCurrent(positionMs: number, autoplay: boolean): void {
    const cur = this.currentItem();
    if (cur === null) {
      this.stopAudio();
      this.sync();
      return;
    }
    const media = this.ensureMedia();
    this.positionMs = Math.max(0, Math.round(Number.isFinite(positionMs) ? positionMs : 0));
    this.durationMs = cur.durationMs !== undefined && cur.durationMs > 0 ? cur.durationMs : 0;
    this.playing = false;
    if (media !== null) {
      media.src = cur.src;
      try {
        media.currentTime = this.positionMs / 1000;
      } catch {
        /* jsdom / 未就绪媒体元素忽略 */
      }
      media.volume = this.volume;
    }
    if (autoplay) this.play();
    else this.sync();
  }

  play(): void {
    if (this.currentItem() === null) return;
    const media = this.ensureMedia();
    this.playing = true;
    if (media !== null) {
      try {
        const result: unknown = media.play();
        if (
          typeof result === "object" &&
          result !== null &&
          typeof (result as Promise<void>).catch === "function"
        ) {
          (result as Promise<void>).catch(() => {
            if (this.playing) {
              this.playing = false;
              this.sync();
            }
          });
        }
      } catch {
        this.playing = false;
      }
    }
    this.sync();
  }

  pause(): void {
    if (this.media !== null) {
      try {
        this.media.pause();
      } catch {
        /* ignore */
      }
    }
    this.playing = false;
    this.sync();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /** 手动下一首：随机模式随机挑另一首；其余顺序前进并在末尾回绕；保持当前播放/暂停态。 */
  next(): void {
    const len = this.queue.length;
    if (len === 0) return;
    let idx: number;
    if (this.mode === "shuffle" && len > 1) idx = this.pickShuffleIndex();
    else idx = (Math.max(0, this.index) + 1) % len;
    this.index = idx;
    this.loadCurrent(0, this.playing);
  }

  /** 手动上一首：播放超过 3 秒先回到本曲开头；否则回退一首（首项回绕到末尾）。 */
  prev(): void {
    const len = this.queue.length;
    if (len === 0) return;
    if (this.positionMs > 3000 || len === 1) {
      this.restartCurrent(this.playing);
      return;
    }
    this.index = (Math.max(0, this.index) - 1 + len) % len;
    this.loadCurrent(0, this.playing);
  }

  seek(positionMs: number): void {
    const max = this.durationMs > 0 ? this.durationMs : Number.POSITIVE_INFINITY;
    const target = clampNumber(positionMs, 0, max);
    this.positionMs = Math.round(target);
    if (this.media !== null) {
      try {
        this.media.currentTime = this.positionMs / 1000;
      } catch {
        /* ignore */
      }
    }
    this.sync();
  }

  setVolume(volume: number): void {
    this.setVolumeInternal(volume);
    this.sync();
  }

  private setVolumeInternal(volume: number): void {
    this.volume = clampNumber(volume, 0, 1);
    if (this.media !== null) this.media.volume = this.volume;
  }

  setMode(mode: PlaybackMode): void {
    if (!PLAYBACK_MODE_CYCLE.includes(mode)) return;
    this.mode = mode;
    this.sync();
  }

  /** 依次切换 order → repeat-all → repeat-one → shuffle → order。 */
  cycleMode(): PlaybackMode {
    const at = PLAYBACK_MODE_CYCLE.indexOf(this.mode);
    const nextMode = PLAYBACK_MODE_CYCLE[(at + 1) % PLAYBACK_MODE_CYCLE.length] ?? "order";
    this.setMode(nextMode);
    return nextMode;
  }

  /** 睡眠定时：minutes 分钟后暂停；null / ≤0 取消。 */
  setSleepTimer(minutes: number | null): void {
    this.clearSleepTimer();
    if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) {
      this.sleepAt = null;
      this.sync();
      return;
    }
    const ms = Math.round(minutes * 60_000);
    this.sleepAt = Date.now() + ms;
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = null;
      this.sleepAt = null;
      this.pause();
    }, ms);
    this.sync();
  }

  private clearSleepTimer(): void {
    if (this.sleepTimer !== null) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
  }

  /** 停止并清空一切（音频 + 外部视频 + 睡眠定时 + 壳条状态）。 */
  clear(): void {
    this.stopAudio();
    this.externalVideo = null;
    this.dismissedVideoId = null;
    this.sync();
  }

  private stopAudio(): void {
    if (this.media !== null) {
      try {
        this.media.pause();
      } catch {
        /* ignore */
      }
      try {
        this.media.removeAttribute("src");
      } catch {
        /* ignore */
      }
    }
    this.queue = [];
    this.index = -1;
    this.playing = false;
    this.positionMs = 0;
    this.durationMs = 0;
    this.clearSleepTimer();
    this.sleepAt = null;
  }

  private restartCurrent(autoplay: boolean): void {
    this.positionMs = 0;
    if (this.media !== null) {
      try {
        this.media.currentTime = 0;
      } catch {
        /* ignore */
      }
    }
    if (autoplay) this.play();
    else this.sync();
  }

  private pickShuffleIndex(): number {
    const len = this.queue.length;
    if (len <= 1) return Math.max(0, this.index);
    const pick = Math.floor(Math.random() * (len - 1));
    const bounded = Math.min(len - 2, Math.max(0, pick));
    return bounded >= this.index ? bounded + 1 : bounded;
  }

  private handleEnded(): void {
    const len = this.queue.length;
    if (len === 0 || this.index < 0) return;
    if (this.mode === "repeat-one") {
      this.restartCurrent(true);
      return;
    }
    if (this.mode === "shuffle") {
      if (len === 1) {
        this.restartCurrent(true);
        return;
      }
      this.index = this.pickShuffleIndex();
      this.loadCurrent(0, true);
      return;
    }
    const nextIdx = this.index + 1;
    if (nextIdx < len) {
      this.index = nextIdx;
      this.loadCurrent(0, true);
      return;
    }
    if (this.mode === "repeat-all") {
      this.index = 0;
      this.loadCurrent(0, true);
      return;
    }
    // order：播完最后一首 → 停在末尾（保持 nowPlaying 可见，playing=false）
    this.playing = false;
    if (this.durationMs > 0) this.positionMs = this.durationMs;
    this.sync();
  }

  // ── 视频面板上报（画中画/播放页的 <video> 由面板承担播放）──────────────

  /**
   * 上报视频播放态给壳条；null = 面板离开播放页（解除收起标记）。
   * 用户点壳条「关闭」后，该视频的后续上报被忽略直到 reportVideo(null) 或被收起标记清除。
   */
  reportVideo(state: VideoNowPlayingState | null): void {
    if (state === null) {
      this.dismissedVideoId = null;
      if (this.externalVideo !== null) {
        this.externalVideo = null;
        this.sync();
      }
      return;
    }
    if (this.dismissedVideoId === state.id) return;
    this.dismissedVideoId = null;
    this.externalVideo = { ...state };
    this.sync();
  }

  /** 释放（测试重置用）：注销控制回调、退订 store、停表、暂停媒体。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearSleepTimer();
    if (this.media !== null) {
      try {
        this.media.pause();
      } catch {
        /* ignore */
      }
      this.media.removeEventListener("timeupdate", this.onTimeUpdate);
      this.media.removeEventListener("durationchange", this.onDurationChange);
      this.media.removeEventListener("loadedmetadata", this.onDurationChange);
      this.media.removeEventListener("ended", this.onEnded);
      this.media.removeEventListener("play", this.onPlayEvent);
      this.media.removeEventListener("pause", this.onPauseEvent);
      this.media.removeEventListener("error", this.onErrorEvent);
      this.media = null;
    }
    this.unsubStore();
    this.unregisterControls?.();
    this.listeners.clear();
    this.queue = [];
    this.index = -1;
    this.playing = false;
    this.externalVideo = null;
    this.snapshot = EMPTY_SNAPSHOT;
  }
}

let singleton: NowPlayingController | null = null;

/** 取壳级单例播放控制器（首次调用时创建并注册 NowPlayingBar 控制回调）。 */
export function getNowPlayingController(): NowPlayingController {
  if (singleton === null) singleton = new NowPlayingController();
  return singleton;
}

/** 仅测试用：销毁单例并清空壳条状态。 */
export function resetNowPlayingControllerForTests(): void {
  if (singleton !== null) {
    singleton.dispose();
    singleton = null;
  }
  useShellStore.getState().setNowPlaying(null);
}

// shell/nowplaying/types.ts — 壳级播放控制器（W9-C）的公共类型。
// 控制器只管「媒体播放器逻辑」：单例 HTMLAudioElement、队列、随机/循环、音量、睡眠定时、画中画视频状态上报；
// 播放状态经 shellStore.nowPlaying 同步给 NowPlayingBar（跨面板持续播放；切面板不销毁控制器）。

/** 播放项种类（与 shellStore.NowPlayingState.kind 一致）。 */
export type NowPlayingKind = "track" | "episode" | "video";

/** 队列中的一项（由面板把 music/video 域记录归一成可播放项后交给控制器）。 */
export interface NowPlayingItem {
  kind: NowPlayingKind;
  /** 域记录 id（music track/episode id、video item id）。 */
  id: string;
  title: string;
  subtitle?: string;
  /** 可播放 URL（经 mcmedia 协议的本地文件或远端音频 URL）。 */
  src: string;
  /** 已知时长（毫秒）；0/缺省 = 由媒体元素探测。 */
  durationMs?: number;
}

/** 播放模式（对齐 music playerState.mode 词表）。 */
export type PlaybackMode = "order" | "shuffle" | "repeat-all" | "repeat-one";

/** 控制器快照（不可变；getSnapshot / subscribe 返回同一引用直到状态变化）。 */
export interface NowPlayingSnapshot {
  queue: readonly NowPlayingItem[];
  /** 当前项下标；-1 = 无当前项。 */
  index: number;
  current: NowPlayingItem | null;
  playing: boolean;
  positionMs: number;
  /** 0 = 未知。 */
  durationMs: number;
  /** 0..1。 */
  volume: number;
  mode: PlaybackMode;
  /** 睡眠定时到点时刻（epoch ms）；null = 未设置。 */
  sleepAt: number | null;
  /** 距离睡眠定时到点的剩余毫秒；null = 未设置。 */
  sleepRemainingMs: number | null;
}

export type NowPlayingListener = (snapshot: NowPlayingSnapshot) => void;

/** 视频面板上报给壳条的视频播放态（播放由面板自己的 <video> 承担）。 */
export interface VideoNowPlayingState {
  id: string;
  title: string;
  subtitle?: string;
  playing: boolean;
  progressMs: number;
  durationMs: number;
}

/** `loadQueue` 的可选项（不传 mode/volume 时保持控制器当前值）。 */
export interface LoadQueueOptions {
  autoplay?: boolean;
  positionMs?: number;
  mode?: PlaybackMode;
  volume?: number;
}

export const PLAYBACK_MODE_CYCLE: readonly PlaybackMode[] = [
  "order",
  "repeat-all",
  "repeat-one",
  "shuffle",
];

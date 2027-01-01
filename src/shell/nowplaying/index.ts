// shell/nowplaying/index.ts — 壳级播放控制器公共出口（W9-C）。
// 面板经相对路径 `../shell/nowplaying` 或 `@/shell/nowplaying` 直接 import（不改 src/shell/index.ts）。
export {
  NowPlayingController,
  getNowPlayingController,
  resetNowPlayingControllerForTests,
  toNowPlayingState,
} from "./controller";
export { PLAYBACK_MODE_CYCLE } from "./types";
export type {
  LoadQueueOptions,
  NowPlayingItem,
  NowPlayingKind,
  NowPlayingListener,
  NowPlayingSnapshot,
  PlaybackMode,
  VideoNowPlayingState,
} from "./types";

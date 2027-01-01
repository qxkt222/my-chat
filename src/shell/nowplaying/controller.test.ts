// @vitest-environment jsdom
// shell/nowplaying/controller.test.ts — 壳级播放控制器（W9-C）：三态、队列/随机/循环、睡眠定时、壳条同步、外部清空。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "@/shell/state/shellStore";
import { resetShellStoreForTests } from "@/shell/state/shellStore";
import { dispatchNowPlayingAction, hasNowPlayingControl } from "@/shell/ui-services";
import {
  PLAYBACK_MODE_CYCLE,
  getNowPlayingController,
  resetNowPlayingControllerForTests,
  toNowPlayingState,
  type NowPlayingItem,
  type NowPlayingSnapshot,
} from "./index";

let playCalls = 0;
let pauseCalls = 0;
let audios: HTMLAudioElement[] = [];

function track(id: string, title: string, durationMs = 240_000): NowPlayingItem {
  return {
    kind: "track",
    id,
    title,
    subtitle: "周杰伦",
    src: `http://mcmedia.localhost/library?path=${encodeURIComponent(`C:/Music/${id}.mp3`)}`,
    durationMs,
  };
}

const THREE: NowPlayingItem[] = [track("t1", "晴天"), track("t2", "七里香"), track("t3", "稻香")];

beforeEach(() => {
  playCalls = 0;
  pauseCalls = 0;
  audios = [];
  resetShellStoreForTests();
  resetNowPlayingControllerForTests();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement
  ) {
    playCalls += 1;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement
  ) {
    pauseCalls += 1;
    this.dispatchEvent(new Event("pause"));
  });
  const orig = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((
    tag: string,
    options?: ElementCreationOptions
  ) => {
    const el = orig(tag, options);
    if (String(tag).toLowerCase() === "audio") audios.push(el as HTMLAudioElement);
    return el;
  }) as typeof document.createElement);
});

afterEach(() => {
  resetNowPlayingControllerForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function media(): HTMLAudioElement {
  const el = audios[0];
  if (el === undefined) throw new Error("controller did not create an audio element");
  return el;
}

function snapshotOf(): NowPlayingSnapshot {
  return getNowPlayingController().getSnapshot();
}

describe("NowPlayingController · 注册与传输", () => {
  it("创建单例即注册 NowPlayingBar 控制回调：dispatchNowPlayingAction 驱动 toggle / next / prev", () => {
    expect(hasNowPlayingControl("toggle")).toBe(false);
    const c = getNowPlayingController();
    expect(hasNowPlayingControl("toggle")).toBe(true);
    expect(hasNowPlayingControl("next")).toBe(true);
    expect(hasNowPlayingControl("prev")).toBe(true);

    c.loadQueue(THREE, 0);
    expect(playCalls).toBe(1);
    expect(snapshotOf().playing).toBe(true);

    expect(dispatchNowPlayingAction("toggle")).toBe(true);
    expect(pauseCalls).toBe(1);
    expect(snapshotOf().playing).toBe(false);
    expect(useShellStore.getState().nowPlaying?.playing).toBe(false);

    dispatchNowPlayingAction("toggle");
    expect(playCalls).toBe(2);
    expect(snapshotOf().playing).toBe(true);

    dispatchNowPlayingAction("next");
    expect(snapshotOf().index).toBe(1);
    expect(snapshotOf().current?.id).toBe("t2");

    dispatchNowPlayingAction("prev");
    expect(snapshotOf().index).toBe(0);
    expect(snapshotOf().current?.id).toBe("t1");
  });

  it("loadQueue 自动播放并把播放态同步到 shellStore.nowPlaying（kind/title/subtitle/playing/progress/duration）", () => {
    const c = getNowPlayingController();
    c.loadQueue(THREE, 1);
    const np = useShellStore.getState().nowPlaying;
    expect(np).toEqual({
      kind: "track",
      title: "七里香",
      subtitle: "周杰伦",
      playing: true,
      progressMs: 0,
      durationMs: 240_000,
    });
    // 媒体元素 src 指向队列项；时间推进 → timeupdate 更新进度；durationchange 更新时长
    const el = media();
    expect(el.src).toContain("mcmedia.localhost/library?path=");
    expect(el.src).toContain(encodeURIComponent("t2.mp3"));
    el.currentTime = 75;
    el.dispatchEvent(new Event("timeupdate"));
    expect(useShellStore.getState().nowPlaying?.progressMs).toBe(75_000);
    Object.defineProperty(el, "duration", { value: 200, configurable: true });
    el.dispatchEvent(new Event("durationchange"));
    expect(useShellStore.getState().nowPlaying?.durationMs).toBe(200_000);
    expect(snapshotOf().durationMs).toBe(200_000);
  });

  it("seek 钳到 [0, duration] 并写 media.currentTime；setVolume 钳到 [0,1]；cycleMode 依次切换四种模式", () => {
    const c = getNowPlayingController();
    c.loadQueue(THREE, 0);
    const el = media();
    c.seek(12_500);
    expect(snapshotOf().positionMs).toBe(12_500);
    expect(el.currentTime).toBe(12.5);
    c.seek(999_999);
    expect(snapshotOf().positionMs).toBe(240_000);
    c.seek(-5);
    expect(snapshotOf().positionMs).toBe(0);

    c.setVolume(1.7);
    expect(snapshotOf().volume).toBe(1);
    expect(el.volume).toBe(1);
    c.setVolume(-0.3);
    expect(snapshotOf().volume).toBe(0);
    expect(el.volume).toBe(0);

    expect(snapshotOf().mode).toBe("order");
    const seen: string[] = [];
    for (let i = 0; i < PLAYBACK_MODE_CYCLE.length; i++) seen.push(c.cycleMode());
    expect(seen).toEqual(["repeat-all", "repeat-one", "shuffle", "order"]);
  });
});

describe("NowPlayingController · 队列 / 随机 / 循环", () => {
  it("order 模式：ended 依次播放下一首，最后一首播完停在末尾（playing=false，不再 play）", () => {
    const c = getNowPlayingController();
    c.loadQueue(THREE, 0);
    const el = media();
    el.dispatchEvent(new Event("ended"));
    expect(snapshotOf().current?.id).toBe("t2");
    expect(snapshotOf().playing).toBe(true);
    el.dispatchEvent(new Event("ended"));
    expect(snapshotOf().current?.id).toBe("t3");
    const playsBeforeEnd = playCalls;
    el.dispatchEvent(new Event("ended"));
    expect(snapshotOf().index).toBe(2);
    expect(snapshotOf().playing).toBe(false);
    expect(playCalls).toBe(playsBeforeEnd);
    expect(useShellStore.getState().nowPlaying?.playing).toBe(false);
  });

  it("repeat-all：末尾回到第一首并续播；repeat-one：ended 重播当前项", () => {
    const c = getNowPlayingController();
    c.loadQueue(THREE, 2, { mode: "repeat-all" });
    const el = media();
    el.dispatchEvent(new Event("ended"));
    expect(snapshotOf().index).toBe(0);
    expect(snapshotOf().current?.id).toBe("t1");
    expect(snapshotOf().playing).toBe(true);

    c.setMode("repeat-one");
    c.seek(10_000);
    const playsBefore = playCalls;
    el.dispatchEvent(new Event("ended"));
    expect(snapshotOf().index).toBe(0);
    expect(snapshotOf().positionMs).toBe(0);
    expect(snapshotOf().playing).toBe(true);
    expect(playCalls).toBe(playsBefore + 1);
  });

  it("shuffle：ended / 手动 next 都挑一个与当前不同的下标（随机源可预测）", () => {
    const c = getNowPlayingController();
    c.loadQueue(THREE, 0, { mode: "shuffle" });
    const el = media();
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);
    el.dispatchEvent(new Event("ended"));
    // 当前 0，pick=0 → >= index 时 +1 → 1
    expect(snapshotOf().index).toBe(1);
    randomSpy.mockReturnValue(0.999);
    c.next();
    // 当前 1，pick=1 → >= 1 时 +1 → 2
    expect(snapshotOf().index).toBe(2);
    randomSpy.mockReturnValue(0);
    c.next();
    // 当前 2，pick=0 → < 2 → 0
    expect(snapshotOf().index).toBe(0);
    expect(snapshotOf().current?.id).toBe("t1");
  });

  it("连续两次 next 可到达任意不同项；enqueueNext 插到当前之后；jumpTo 越界忽略", () => {
    const c = getNowPlayingController();
    c.loadQueue([track("a", "A"), track("b", "B")], 0);
    c.pause();
    c.enqueueNext(track("x", "X"));
    expect(snapshotOf().queue.map((q) => q.id)).toEqual(["a", "x", "b"]);
    // 暂停态手动 next 保持暂停
    c.next();
    expect(snapshotOf().current?.id).toBe("x");
    expect(snapshotOf().playing).toBe(false);
    c.jumpTo(99);
    expect(snapshotOf().index).toBe(1);
    c.jumpTo(2);
    expect(snapshotOf().current?.id).toBe("b");
    expect(snapshotOf().playing).toBe(true);
    c.enqueue(track("y", "Y"));
    expect(snapshotOf().queue.map((q) => q.id)).toEqual(["a", "x", "b", "y"]);
    // 播放超过 3 秒时 prev 回到本曲开头而不是上一首
    c.seek(5_000);
    c.prev();
    expect(snapshotOf().index).toBe(2);
    expect(snapshotOf().positionMs).toBe(0);
  });
});

describe("NowPlayingController · 睡眠定时 / 壳条关闭 / 视频上报", () => {
  it("睡眠定时：到点自动暂停并清空 sleepAt；取消后不再触发", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
    const c = getNowPlayingController();
    c.loadQueue(THREE, 0);
    c.setSleepTimer(15);
    expect(snapshotOf().sleepAt).toBe(Date.now() + 15 * 60_000);
    expect(snapshotOf().sleepRemainingMs).toBe(15 * 60_000);
    vi.advanceTimersByTime(14 * 60_000);
    expect(snapshotOf().playing).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(snapshotOf().playing).toBe(false);
    expect(snapshotOf().sleepAt).toBeNull();
    expect(useShellStore.getState().nowPlaying?.playing).toBe(false);

    // 取消：设定后立即取消 → 到点仍保持播放
    c.play();
    c.setSleepTimer(5);
    c.setSleepTimer(null);
    expect(snapshotOf().sleepAt).toBeNull();
    vi.advanceTimersByTime(10 * 60_000);
    expect(snapshotOf().playing).toBe(true);
  });

  it("壳条关闭（external setNowPlaying(null)）→ 控制器停止播放、清空队列并隐藏播放条", () => {
    const c = getNowPlayingController();
    c.loadQueue(THREE, 0);
    expect(useShellStore.getState().nowPlaying).not.toBeNull();
    expect(snapshotOf().playing).toBe(true);
    // NowPlayingBar 的关闭按钮只做 setNowPlaying(null)
    useShellStore.getState().setNowPlaying(null);
    expect(useShellStore.getState().nowPlaying).toBeNull();
    expect(snapshotOf().queue).toEqual([]);
    expect(snapshotOf().index).toBe(-1);
    expect(snapshotOf().playing).toBe(false);
    expect(media().getAttribute("src")).toBeNull();
  });

  it("clear() 清空队列/进度/睡眠定时并隐藏播放条；订阅者收到最终快照", () => {
    vi.useFakeTimers();
    const c = getNowPlayingController();
    const seen: (string | null)[] = [];
    const off = c.subscribe((s) => {
      seen.push(s.current?.id ?? null);
    });
    c.loadQueue(THREE, 1);
    c.setSleepTimer(30);
    c.clear();
    expect(seen[0]).toBe("t2");
    expect(seen[seen.length - 1]).toBeNull();
    expect(snapshotOf().queue).toEqual([]);
    expect(snapshotOf().sleepAt).toBeNull();
    expect(useShellStore.getState().nowPlaying).toBeNull();
    const count = seen.length;
    off();
    c.loadQueue(THREE, 0);
    expect(seen).toHaveLength(count);
  });

  it("reportVideo：视频面板上报后壳条 kind=video；用户关闭壳条后忽略同 id 后续上报，reportVideo(null) 解除", () => {
    const c = getNowPlayingController();
    c.reportVideo({
      id: "vid-1",
      title: "纪录片",
      subtitle: "第 1 集",
      playing: true,
      progressMs: 30_000,
      durationMs: 120_000,
    });
    expect(useShellStore.getState().nowPlaying).toEqual({
      kind: "video",
      title: "纪录片",
      subtitle: "第 1 集",
      playing: true,
      progressMs: 30_000,
      durationMs: 120_000,
    });
    // 用户点了壳条关闭
    useShellStore.getState().setNowPlaying(null);
    expect(useShellStore.getState().nowPlaying).toBeNull();
    // 面板后续进度上报被忽略（不重新弹出播放条）
    c.reportVideo({
      id: "vid-1",
      title: "纪录片",
      playing: true,
      progressMs: 40_000,
      durationMs: 120_000,
    });
    expect(useShellStore.getState().nowPlaying).toBeNull();
    // 离开播放页 → 解除；再次进入同名视频可重新展示
    c.reportVideo(null);
    c.reportVideo({
      id: "vid-1",
      title: "纪录片",
      playing: false,
      progressMs: 40_000,
      durationMs: 120_000,
    });
    expect(useShellStore.getState().nowPlaying?.kind).toBe("video");
    expect(useShellStore.getState().nowPlaying?.playing).toBe(false);
    // 音频接管：载入音频队列后外部视频态被替换
    c.loadQueue(THREE, 0);
    expect(useShellStore.getState().nowPlaying?.kind).toBe("track");
  });

  it("toNowPlayingState：空快照 → null；缺 subtitle 时不写 subtitle 字段", () => {
    expect(toNowPlayingState(snapshotOf(), null)).toBeNull();
    const state = toNowPlayingState(
      {
        queue: [],
        index: 0,
        current: { kind: "episode", id: "e1", title: "第 1 期", src: "http://x/a.mp3" },
        playing: false,
        positionMs: 5,
        durationMs: 0,
        volume: 1,
        mode: "order",
        sleepAt: null,
        sleepRemainingMs: null,
      },
      null
    );
    expect(state).toEqual({
      kind: "episode",
      title: "第 1 期",
      playing: false,
      progressMs: 5,
      durationMs: 0,
    });
    expect("subtitle" in (state ?? {})).toBe(false);
  });
});

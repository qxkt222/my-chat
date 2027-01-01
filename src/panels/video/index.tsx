// panels/video/index.tsx — 视频 / 播放器面板（W9-C 真实实现；03 §4.6，04-waves W9-F）。
// 主视图：左（全部/最近添加/继续观看/已看完/片单/标签/文件夹）+ 中（海报网格 16:9、时长角标、进度条；空态「添加视频」）；
// 播放页：大播放器 + 倍速/全屏/画中画 + 续看 lastPositionMs + 标记已看完 + 字幕（srt→vtt 加载 / 延迟微调）+ 截帧→gallery
// + 信息/操作 + 右侧播放队列/连播。
// 迷你路由：`#/video?mini=<id>`（SecondaryWindowHost 的 pip-<id> 次级窗口）存在 mini 参数时只渲染纯迷你播放页。
// 数据面只经 kernel.rpc("video", ...) 与 gallery/ingest（docs/kernel-namespaces.md §5）；本地文件经 mcmedia 协议 URL。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；消息分片 src/lib/i18n/v6/video.ts（index.ts 由 W9 收尾登记）。

import type { ReactNode } from "react";
import type { PanelProps } from "../types";
import { VideoMain } from "./VideoMain";
import { VideoMiniPage } from "./VideoMiniPage";

export default function VideoPanel(props: PanelProps): ReactNode {
  const mini = props.params.get("mini");
  if (mini !== null && mini !== "") {
    return <VideoMiniPage kernel={props.kernel} i18n={props.i18n} videoId={mini} />;
  }
  return <VideoMain {...props} />;
}

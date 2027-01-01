// panels/music/index.tsx — 音乐 / 播客面板（W9-C 真实实现；03 §4.5，04-waves W9-E）。
// 布局：左（资料库：歌曲/专辑/艺人/歌单/播客/文件夹）+ 中（列表或专辑封面网格、搜索/排序）+ 右 Inspector（播放队列 + LRC 歌词）
// + 底部传输条；首次使用空态「添加音乐文件夹」；播放交给壳级单例控制器（src/shell/nowplaying，跨面板持续播放）。
// 数据面只经 kernel.rpc("music", ...)（docs/kernel-namespaces.md §5 music）；本地文件经 mcmedia 协议 URL。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；消息分片 src/lib/i18n/v6/music.ts（index.ts 由 W9 收尾登记）。

import type { ReactNode } from "react";
import type { PanelProps } from "../types";
import { AddFolderForm, MusicFeedback, MusicLibrary } from "./MusicLibrary";
import { MusicInspector } from "./MusicInspector";
import { MusicSidebar } from "./MusicSidebar";
import { MusicTransport } from "./MusicTransport";
import { useMusic } from "./useMusic";
import css from "./music.module.css";

export default function MusicPanel(props: PanelProps): ReactNode {
  const c = useMusic(props);
  const { t } = c;
  const isEmpty =
    c.phase === "ready" &&
    c.roots.length === 0 &&
    c.albums.length === 0 &&
    c.artists.length === 0 &&
    c.playlists.length === 0 &&
    c.shows.length === 0 &&
    c.tracks.length === 0;

  return (
    <section
      className={css.root}
      data-testid="panel-music"
      data-panel-id="music"
      data-phase={c.phase}
    >
      <header className={css.header}>
        <div className={css.headerTitles}>
          <h1 className={css.title}>{t("panel.music.title")}</h1>
          <span className={css.subtitle}>{t("panel.music.subtitle")}</span>
        </div>
        {c.scan !== null ? (
          <span className={css.headerScan} data-testid="music-scan-progress" role="status">
            {t("panel.music.folder.scanProgress", {
              processed: c.scan.processed,
              total: c.scan.total,
            })}
          </span>
        ) : null}
      </header>

      {c.phase === "loading" ? (
        <div className={css.stateBox} data-testid="music-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panel.music.loading")}</p>
        </div>
      ) : c.phase === "error" ? (
        <div className={css.stateBox} data-testid="music-error" role="alert">
          <h2 className={css.stateTitle}>{t("panel.music.err.prefix")}</h2>
          {c.bootError !== null && c.bootError.code !== "" ? (
            <code className={css.errorCode} data-testid="music-error-code">
              {c.bootError.code}
            </code>
          ) : null}
          {c.bootError !== null && c.bootError.message !== "" ? (
            <p className={css.hint}>{c.bootError.message}</p>
          ) : null}
          <button type="button" className={css.button} data-testid="music-retry" onClick={c.retry}>
            {t("panel.music.retry")}
          </button>
        </div>
      ) : isEmpty ? (
        <div className={css.stateBox} data-testid="music-empty">
          <h2 className={css.stateTitle}>{t("panel.music.empty.title")}</h2>
          <p className={css.hint}>{t("panel.music.empty.hint")}</p>
          <h3 className={css.inspectorTitle}>{t("panel.music.empty.addFolder")}</h3>
          <div data-testid="music-empty-add">
            <AddFolderForm c={c} />
          </div>
          <MusicFeedback c={c} />
        </div>
      ) : (
        <div className={css.layout}>
          <MusicSidebar c={c} />
          <main className={css.center}>
            <MusicLibrary c={c} />
            <MusicTransport c={c} />
          </main>
          <MusicInspector c={c} />
        </div>
      )}
    </section>
  );
}

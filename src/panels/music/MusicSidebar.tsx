// panels/music/MusicSidebar.tsx — 左侧资料库导航（W9-C）：歌曲 / 专辑 / 艺人 / 歌单 / 播客 / 文件夹。

import type { ReactNode } from "react";
import { LIBRARY_SECTIONS, type LibrarySection } from "./types";
import type { MusicController } from "./useMusic";
import css from "./music.module.css";

const SECTION_LABEL_KEY: Record<LibrarySection, string> = {
  tracks: "panel.music.nav.tracks",
  albums: "panel.music.nav.albums",
  artists: "panel.music.nav.artists",
  playlists: "panel.music.nav.playlists",
  podcasts: "panel.music.nav.podcasts",
  folders: "panel.music.nav.folders",
};

export function MusicSidebar({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  const counts: Record<LibrarySection, number> = {
    tracks: c.tracks.length,
    albums: c.albums.length,
    artists: c.artists.length,
    playlists: c.playlists.length,
    podcasts: c.shows.length,
    folders: c.roots.length,
  };
  return (
    <nav
      className={css.sidebar}
      aria-label={t("panel.music.nav.label")}
      data-testid="music-sidebar"
    >
      <span className={css.sidebarLabel}>{t("panel.music.nav.label")}</span>
      {LIBRARY_SECTIONS.map((section) => {
        const active = c.section === section;
        return (
          <button
            key={section}
            type="button"
            className={`${css.navItem} ${active ? css.navItemActive : ""}`}
            aria-current={active ? "page" : undefined}
            data-testid={`music-nav-${section}`}
            data-active={active ? "true" : "false"}
            onClick={() => {
              c.selectSection(section);
            }}
          >
            <span>{t(SECTION_LABEL_KEY[section])}</span>
            {counts[section] > 0 ? <span className={css.navCount}>{counts[section]}</span> : null}
          </button>
        );
      })}
    </nav>
  );
}

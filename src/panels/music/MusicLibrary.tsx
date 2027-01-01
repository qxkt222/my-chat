// panels/music/MusicLibrary.tsx — 中间资料库视图（W9-C）：歌曲表 / 专辑网格 / 艺人 / 歌单 / 播客剧集 / 文件夹。
// 空态「添加音乐文件夹」的表单（AddFolderForm）同时用于全局面板空态与「文件夹」分区。

import { useState, type FormEvent, type ReactNode } from "react";
import { episodeSourceUrl, filesMediaUrl, formatDuration, formatMs } from "./logic";
import { TRACK_SORTS, type Album, type Track, type TrackSort } from "./types";
import type { CenterView, MusicController } from "./useMusic";
import css from "./music.module.css";

const SORT_LABEL_KEY: Record<TrackSort, string> = {
  default: "panel.music.sort.default",
  title: "panel.music.sort.title",
  artist: "panel.music.sort.artist",
  album: "panel.music.sort.album",
  addedAt: "panel.music.sort.addedAt",
  duration: "panel.music.sort.duration",
};

function headingKey(view: CenterView): string {
  switch (view) {
    case "tracks":
      return "panel.music.nav.tracks";
    case "albums":
    case "albumTracks":
      return "panel.music.nav.albums";
    case "artists":
    case "artistTracks":
      return "panel.music.nav.artists";
    case "playlists":
    case "playlistTracks":
      return "panel.music.nav.playlists";
    case "shows":
    case "episodes":
      return "panel.music.nav.podcasts";
    default:
      return "panel.music.nav.folders";
  }
}

/** 操作结果横幅（错误码文案 + 可关闭）/ 成功提示。 */
export function MusicFeedback({ c }: { c: MusicController }): ReactNode {
  if (c.banner === null && c.notice === null) return null;
  return (
    <>
      {c.banner !== null ? (
        <div
          className={css.banner}
          role="alert"
          data-testid="music-banner"
          data-code={c.banner.code}
        >
          <span className={css.bannerText}>
            {c.t(c.bannerKey ?? "panel.music.err.prefix")}
            {c.banner.code !== "" ? ` (${c.banner.code})` : ""}
          </span>
          <button
            type="button"
            className={css.rowButton}
            data-testid="music-banner-dismiss"
            onClick={c.dismissBanner}
          >
            ×
          </button>
        </div>
      ) : null}
      {c.notice !== null ? (
        <div className={css.notice} role="status" data-testid="music-notice">
          {c.notice}
        </div>
      ) : null}
    </>
  );
}

/** 添加音乐文件夹表单：输入绝对路径 → music/scanFolder（内核校验存在性/目录；不经 host.fs.stat）。 */
export function AddFolderForm({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const scanning = c.scan !== null;
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (submitting || scanning) return;
    setSubmitting(true);
    void c.addFolder(value).then((ok) => {
      if (ok) setValue("");
      setSubmitting(false);
    });
  };
  return (
    <form className={css.formRow} onSubmit={onSubmit} data-testid="music-folder-form">
      <input
        className={css.input}
        type="text"
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
        }}
        placeholder={t("panel.music.folder.placeholder")}
        aria-label={t("panel.music.folder.inputLabel")}
        data-testid="music-folder-input"
      />
      <button
        type="submit"
        className={`${css.button} ${css.buttonPrimary}`}
        disabled={submitting || scanning}
        data-testid="music-folder-add"
      >
        {scanning ? t("panel.music.folder.scanning") : t("panel.music.folder.add")}
      </button>
      <p className={css.hint}>{t("panel.music.folder.pickGap")}</p>
    </form>
  );
}

function TracksTable({
  c,
  targetPlaylistId,
  playlistContext,
}: {
  c: MusicController;
  targetPlaylistId: string;
  playlistContext: string | null;
}): ReactNode {
  const { t } = c;
  if (c.tracksLoading && c.tracks.length === 0) {
    return (
      <p className={css.emptyHint} role="status" data-testid="music-tracks-loading">
        {t("panel.music.loading")}
      </p>
    );
  }
  if (c.tracks.length === 0) {
    return (
      <p className={css.emptyHint} data-testid="music-tracks-empty">
        {t("panel.music.tracks.empty")}
      </p>
    );
  }
  return (
    <div className={css.table} data-testid="music-track-list">
      <div className={css.tableHead}>
        <span>{t("panel.music.col.title")}</span>
        <span>{t("panel.music.col.artist")}</span>
        <span>{t("panel.music.col.album")}</span>
        <span>{t("panel.music.col.duration")}</span>
        <span>{t("panel.music.col.actions")}</span>
      </div>
      {c.tracks.map((track) => {
        const active = c.snapshot.current?.kind === "track" && c.snapshot.current.id === track.id;
        return (
          <TrackRow
            key={track.id}
            c={c}
            track={track}
            active={active}
            targetPlaylistId={targetPlaylistId}
            playlistContext={playlistContext}
          />
        );
      })}
    </div>
  );
}

function TrackRow({
  c,
  track,
  active,
  targetPlaylistId,
  playlistContext,
}: {
  c: MusicController;
  track: Track;
  active: boolean;
  targetPlaylistId: string;
  playlistContext: string | null;
}): ReactNode {
  const { t } = c;
  return (
    <div
      className={`${css.row} ${active ? css.rowActive : ""}`}
      data-testid="music-track-row"
      data-track-id={track.id}
      data-active={active ? "true" : "false"}
    >
      <span className={css.cell}>
        <span data-testid="music-track-title">{track.title}</span>
        {track.missing ? <span className={css.badge}>{t("panel.music.badge.missing")}</span> : null}
      </span>
      <span className={`${css.cell} ${css.cellMuted}`}>{track.artist || "—"}</span>
      <span className={`${css.cell} ${css.cellMuted}`}>{track.album || "—"}</span>
      <span className={css.cellTime}>{formatDuration(track.durationMs)}</span>
      <span className={css.rowActions}>
        <button
          type="button"
          className={css.rowButton}
          disabled={track.missing}
          data-testid="music-track-play"
          onClick={() => {
            c.playTracks(c.tracks, track.id);
          }}
        >
          {t("panel.music.action.play")}
        </button>
        <button
          type="button"
          className={css.rowButton}
          disabled={track.missing}
          data-testid="music-track-next"
          onClick={() => {
            c.playNext(track);
          }}
        >
          {t("panel.music.action.playNext")}
        </button>
        <button
          type="button"
          className={css.rowButton}
          disabled={track.missing}
          data-testid="music-track-queue"
          onClick={() => {
            c.enqueue(track);
          }}
        >
          {t("panel.music.action.queue")}
        </button>
        {targetPlaylistId !== "" ? (
          <button
            type="button"
            className={css.rowButton}
            data-testid="music-track-add-playlist"
            onClick={() => {
              void c.addToPlaylist(targetPlaylistId, track);
            }}
          >
            {t("panel.music.action.addToPlaylist")}
          </button>
        ) : null}
        {playlistContext !== null ? (
          <button
            type="button"
            className={css.rowButton}
            data-testid="music-track-remove-playlist"
            onClick={() => {
              void c.removeFromPlaylist(playlistContext, track.id);
            }}
          >
            {t("panel.music.action.removeFromPlaylist")}
          </button>
        ) : null}
      </span>
    </div>
  );
}

function AlbumsGrid({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  if (c.albums.length === 0) {
    return (
      <p className={css.emptyHint} data-testid="music-albums-empty">
        {t("panel.music.albums.empty")}
      </p>
    );
  }
  return (
    <div className={css.grid} data-testid="music-album-grid">
      {c.albums.map((album: Album) => {
        const cover = filesMediaUrl(album.coverPath);
        return (
          <button
            key={`${album.name}\u0000${album.artist}`}
            type="button"
            className={css.card}
            data-testid="music-album-card"
            data-album={album.name}
            data-artist={album.artist}
            onClick={() => {
              c.selectAlbum(album);
            }}
          >
            {cover !== null ? (
              <img className={css.cover} src={cover} alt="" />
            ) : (
              <div className={css.cover} aria-hidden="true" />
            )}
            <span className={css.cardTitle}>{album.name}</span>
            <span className={css.cardMeta}>{album.artist || "—"}</span>
            <span className={css.cardMeta}>
              {t("panel.music.albums.meta", {
                count: album.trackCount,
                duration: formatMs(album.durationMs),
              })}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ArtistsList({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  if (c.artists.length === 0) {
    return (
      <p className={css.emptyHint} data-testid="music-artists-empty">
        {t("panel.music.artists.empty")}
      </p>
    );
  }
  return (
    <ul className={css.simpleList} data-testid="music-artist-list">
      {c.artists.map((artist) => (
        <li key={artist.name} className={css.simpleRow} data-testid="music-artist-row">
          <div className={css.simpleRowMain}>
            <span className={css.simpleRowTitle}>{artist.name}</span>
            <span className={css.simpleRowMeta}>
              {t("panel.music.artists.meta", {
                albums: artist.albumCount,
                tracks: artist.trackCount,
              })}
            </span>
          </div>
          <button
            type="button"
            className={css.rowButton}
            data-testid="music-artist-open"
            onClick={() => {
              c.selectArtist(artist.name);
            }}
          >
            {t("panel.music.action.open")}
          </button>
        </li>
      ))}
    </ul>
  );
}

function PlaylistsList({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (submitting || name.trim() === "") return;
    setSubmitting(true);
    void c.createPlaylist(name).then((ok) => {
      if (ok) setName("");
      setSubmitting(false);
    });
  };
  return (
    <>
      <form className={css.formRow} onSubmit={onSubmit} data-testid="music-playlist-form">
        <input
          className={css.input}
          type="text"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
          placeholder={t("panel.music.playlists.newPlaceholder")}
          aria-label={t("panel.music.playlists.newLabel")}
          data-testid="music-playlist-name"
        />
        <button
          type="submit"
          className={`${css.button} ${css.buttonPrimary}`}
          disabled={submitting || name.trim() === ""}
          data-testid="music-playlist-create"
        >
          {t("panel.music.playlists.create")}
        </button>
      </form>
      {c.playlists.length === 0 ? (
        <p className={css.emptyHint} data-testid="music-playlists-empty">
          {t("panel.music.playlists.empty")}
        </p>
      ) : (
        <ul className={css.simpleList} data-testid="music-playlist-list">
          {c.playlists.map((playlist) => (
            <li
              key={playlist.id}
              className={css.simpleRow}
              data-testid="music-playlist-row"
              data-playlist-id={playlist.id}
            >
              <div className={css.simpleRowMain}>
                <span className={css.simpleRowTitle}>{playlist.name}</span>
                <span className={css.simpleRowMeta}>
                  {t("panel.music.playlists.count", { count: playlist.trackIds.length })}
                </span>
              </div>
              <button
                type="button"
                className={css.rowButton}
                data-testid="music-playlist-open"
                onClick={() => {
                  c.selectPlaylist(playlist.id);
                }}
              >
                {t("panel.music.action.open")}
              </button>
              <button
                type="button"
                className={css.rowButton}
                data-testid="music-playlist-delete"
                onClick={() => {
                  void c.deletePlaylist(playlist.id);
                }}
              >
                {t("panel.music.playlists.delete")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ShowsList({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  const [feed, setFeed] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (submitting || feed.trim() === "") return;
    setSubmitting(true);
    void c.subscribeShow(feed).then((ok) => {
      if (ok) setFeed("");
      setSubmitting(false);
    });
  };
  return (
    <>
      <form className={css.formRow} onSubmit={onSubmit} data-testid="music-feed-form">
        <input
          className={css.input}
          type="text"
          value={feed}
          onChange={(event) => {
            setFeed(event.target.value);
          }}
          placeholder={t("panel.music.podcasts.feedPlaceholder")}
          aria-label={t("panel.music.podcasts.feedLabel")}
          data-testid="music-feed-input"
        />
        <button
          type="submit"
          className={`${css.button} ${css.buttonPrimary}`}
          disabled={submitting || feed.trim() === ""}
          data-testid="music-feed-subscribe"
        >
          {t("panel.music.podcasts.subscribe")}
        </button>
      </form>
      {c.shows.length === 0 ? (
        <p className={css.emptyHint} data-testid="music-shows-empty">
          {t("panel.music.podcasts.empty")}
        </p>
      ) : (
        <ul className={css.simpleList} data-testid="music-show-list">
          {c.shows.map((show) => (
            <li
              key={show.id}
              className={css.simpleRow}
              data-testid="music-show-row"
              data-show-id={show.id}
            >
              <div className={css.simpleRowMain}>
                <span className={css.simpleRowTitle}>{show.title}</span>
                <span className={css.simpleRowMeta}>{show.author ?? show.feedUrl}</span>
              </div>
              <button
                type="button"
                className={css.rowButton}
                data-testid="music-show-open"
                onClick={() => {
                  c.selectShow(show.id);
                }}
              >
                {t("panel.music.action.open")}
              </button>
              <button
                type="button"
                className={css.rowButton}
                data-testid="music-show-unsubscribe"
                onClick={() => {
                  void c.unsubscribeShow(show.id);
                }}
              >
                {t("panel.music.podcasts.unsubscribe")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function EpisodesList({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  if (c.episodes.length === 0) {
    return (
      <p className={css.emptyHint} data-testid="music-episodes-empty">
        {t("panel.music.podcasts.episodesEmpty")}
      </p>
    );
  }
  return (
    <>
      <p className={css.hint}>{t("panel.music.podcasts.onlineHint")}</p>
      <ul className={css.simpleList} data-testid="music-episode-list">
        {c.episodes.map((ep) => {
          const active = c.snapshot.current?.kind === "episode" && c.snapshot.current.id === ep.id;
          const playable = episodeSourceUrl(ep) !== null;
          const meta = [ep.publishedAt ?? "", formatDuration(ep.durationMs)]
            .filter((part) => part !== "")
            .join(" · ");
          return (
            <li
              key={ep.id}
              className={css.simpleRow}
              data-testid="music-episode-row"
              data-episode-id={ep.id}
              data-active={active ? "true" : "false"}
            >
              <div className={css.simpleRowMain}>
                <span className={css.simpleRowTitle}>
                  {ep.title}
                  {ep.played ? (
                    <span className={`${css.badge} ${css.badgeMuted}`}>
                      {t("panel.music.podcasts.played")}
                    </span>
                  ) : null}
                </span>
                <span className={css.simpleRowMeta}>{meta}</span>
              </div>
              <button
                type="button"
                className={css.rowButton}
                disabled={!playable}
                data-testid="music-episode-play"
                onClick={() => {
                  c.playEpisodeList(c.episodes, ep.id);
                }}
              >
                {t("panel.music.action.play")}
              </button>
              {ep.downloadedPath === null ? (
                <button
                  type="button"
                  className={css.rowButton}
                  data-testid="music-episode-download"
                  onClick={() => {
                    void c.downloadEpisode(ep.id);
                  }}
                >
                  {t("panel.music.podcasts.download")}
                </button>
              ) : (
                <span
                  className={`${css.badge} ${css.badgeMuted}`}
                  data-testid="music-episode-downloaded"
                >
                  {t("panel.music.podcasts.downloaded")}
                </span>
              )}
              <button
                type="button"
                className={css.rowButton}
                data-testid="music-episode-mark"
                onClick={() => {
                  void c.markPlayed(ep.id, !ep.played);
                }}
              >
                {t("panel.music.podcasts.markPlayed")}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function FoldersView({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  return (
    <>
      <AddFolderForm c={c} />
      {c.roots.length === 0 ? (
        <p className={css.emptyHint} data-testid="music-roots-empty">
          {t("panel.music.folder.none")}
        </p>
      ) : (
        <ul className={css.simpleList} data-testid="music-root-list">
          {c.roots.map((root) => (
            <li key={root} className={css.simpleRow} data-testid="music-root-row" data-root={root}>
              <div className={css.simpleRowMain}>
                <span className={css.simpleRowTitle}>{root}</span>
              </div>
              <button
                type="button"
                className={css.rowButton}
                data-testid="music-root-remove"
                onClick={() => {
                  void c.removeFolder(root);
                }}
              >
                {t("panel.music.folder.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** 中间区：工具栏（搜索/排序/播放全部/返回/加入歌单目标）+ 对应视图 + 反馈横幅。 */
export function MusicLibrary({ c }: { c: MusicController }): ReactNode {
  const { t } = c;
  const [targetPlaylistId, setTargetPlaylistId] = useState("");
  const effectiveTarget = c.playlists.some((p) => p.id === targetPlaylistId)
    ? targetPlaylistId
    : (c.selectedPlaylist?.id ?? "");
  const isTracksView =
    c.view === "tracks" ||
    c.view === "albumTracks" ||
    c.view === "artistTracks" ||
    c.view === "playlistTracks";
  const isDrill =
    c.view === "albumTracks" ||
    c.view === "artistTracks" ||
    c.view === "playlistTracks" ||
    c.view === "episodes";

  let heading = t(headingKey(c.view));
  if (c.view === "albumTracks" && c.albumSel !== null) heading = c.albumSel.name;
  else if (c.view === "artistTracks" && c.artistSel !== null) heading = c.artistSel;
  else if (c.view === "playlistTracks" && c.selectedPlaylist !== null)
    heading = c.selectedPlaylist.name;
  else if (c.view === "episodes" && c.selectedShow !== null) heading = c.selectedShow.title;

  return (
    <>
      <div className={css.toolbar} data-testid="music-toolbar">
        {isDrill ? (
          <button
            type="button"
            className={css.button}
            data-testid="music-back"
            onClick={c.backToParent}
          >
            ← {t("panel.music.action.back")}
          </button>
        ) : null}
        <h2 className={css.toolbarTitle} data-testid="music-heading">
          {heading}
        </h2>
        {isTracksView ? (
          <>
            <span className={css.navCount} data-testid="music-track-count">
              {t("panel.music.tracks.count", { count: c.tracks.length })}
            </span>
            <span className={css.toolbarSpacer} />
            <input
              className={`${css.input} ${css.searchInput}`}
              type="search"
              value={c.query}
              onChange={(event) => {
                c.setQuery(event.target.value);
              }}
              placeholder={t("panel.music.search.placeholder")}
              aria-label={t("panel.music.search.label")}
              data-testid="music-search"
            />
            <select
              className={css.select}
              value={c.sort}
              aria-label={t("panel.music.sort.label")}
              data-testid="music-sort"
              onChange={(event) => {
                c.setSort(event.target.value as TrackSort);
              }}
            >
              {TRACK_SORTS.map((sortKey) => (
                <option key={sortKey} value={sortKey}>
                  {t(SORT_LABEL_KEY[sortKey])}
                </option>
              ))}
            </select>
            {c.playlists.length > 0 ? (
              <select
                className={css.select}
                value={effectiveTarget}
                aria-label={t("panel.music.playlists.choose")}
                data-testid="music-add-playlist-select"
                onChange={(event) => {
                  setTargetPlaylistId(event.target.value);
                }}
              >
                <option value="">{t("panel.music.playlists.choose")}</option>
                {c.playlists.map((playlist) => (
                  <option key={playlist.id} value={playlist.id}>
                    {playlist.name}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              className={`${css.button} ${css.buttonPrimary}`}
              data-testid="music-play-all"
              disabled={c.tracks.length === 0}
              onClick={c.playAll}
            >
              {t("panel.music.action.playAll")}
            </button>
            {c.view === "playlistTracks" && c.playlistSel !== null ? (
              <button
                type="button"
                className={`${css.button} ${css.buttonDanger}`}
                data-testid="music-playlist-delete-current"
                onClick={() => {
                  void c.deletePlaylist(c.playlistSel ?? "");
                }}
              >
                {t("panel.music.playlists.delete")}
              </button>
            ) : null}
          </>
        ) : null}
        {c.view === "episodes" && c.showSel !== null ? (
          <>
            <span className={css.toolbarSpacer} />
            <button
              type="button"
              className={css.button}
              data-testid="music-show-refresh"
              onClick={() => {
                void c.refreshShow(c.showSel ?? "");
              }}
            >
              {t("panel.music.podcasts.refresh")}
            </button>
            <button
              type="button"
              className={`${css.button} ${css.buttonDanger}`}
              data-testid="music-show-unsubscribe"
              onClick={() => {
                void c.unsubscribeShow(c.showSel ?? "");
              }}
            >
              {t("panel.music.podcasts.unsubscribe")}
            </button>
          </>
        ) : null}
      </div>
      <MusicFeedback c={c} />
      <div className={css.content} data-testid="music-content" data-view={c.view}>
        {isTracksView ? (
          <TracksTable
            c={c}
            targetPlaylistId={effectiveTarget}
            playlistContext={c.view === "playlistTracks" ? c.playlistSel : null}
          />
        ) : null}
        {c.view === "albums" ? <AlbumsGrid c={c} /> : null}
        {c.view === "artists" ? <ArtistsList c={c} /> : null}
        {c.view === "playlists" ? <PlaylistsList c={c} /> : null}
        {c.view === "shows" ? <ShowsList c={c} /> : null}
        {c.view === "episodes" ? <EpisodesList c={c} /> : null}
        {c.view === "folders" ? <FoldersView c={c} /> : null}
      </div>
    </>
  );
}

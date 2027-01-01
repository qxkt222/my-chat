// panels/characters/CharacterAvatar.tsx — 角色卡头像（经 host.fs.readBytes 读成 data URL；带内存缓存）。
// 不直接用 convertFileSrc（避免面板直连 @tauri-apps/api；测试/非 Tauri 环境同样可跑）。

import { useEffect, useState, type ReactNode } from "react";
import { Users } from "lucide-react";
import type { CharacterCard } from "@/types";
import type { CharactersClient } from "./data";
import css from "./CharactersPanel.module.css";

const avatarCache = new Map<string, string>();
const MAX_CACHE = 64;

export function __clearAvatarCacheForTests(): void {
  avatarCache.clear();
}

export interface CharacterAvatarProps {
  card: Pick<CharacterCard, "name" | "avatarPath">;
  client: Pick<CharactersClient, "readAvatarDataUrl">;
  size: "sm" | "md" | "lg";
}

export function CharacterAvatar({ card, client, size }: CharacterAvatarProps): ReactNode {
  const path = card.avatarPath;
  // 已加载结果按 path 归属（path 变化后旧结果自然失效，无需在 effect 里同步 setState）。
  const [loaded, setLoaded] = useState<{ path: string; url: string | null } | null>(null);

  useEffect(() => {
    let alive = true;
    if (path === "" || avatarCache.has(path)) return;
    void client
      .readAvatarDataUrl({ avatarPath: path })
      .then((dataUrl) => {
        if (dataUrl !== null) {
          if (avatarCache.size >= MAX_CACHE) {
            const oldest = avatarCache.keys().next().value;
            if (oldest !== undefined) avatarCache.delete(oldest);
          }
          avatarCache.set(path, dataUrl);
        }
        if (alive) setLoaded({ path, url: dataUrl });
      })
      .catch(() => {
        if (alive) setLoaded({ path, url: null });
      });
    return () => {
      alive = false;
    };
  }, [path, client]);

  const url =
    path === ""
      ? null
      : (avatarCache.get(path) ?? (loaded !== null && loaded.path === path ? loaded.url : null));
  const boxClass = size === "lg" ? css.avatarLg : size === "md" ? css.avatarMd : css.avatarSm;
  return (
    <span className={`${css.avatar} ${boxClass}`} data-testid="character-avatar" data-size={size}>
      {url !== null ? (
        <img src={url} alt={card.name} className={css.avatarImg} />
      ) : (
        <Users
          size={size === "lg" ? 28 : 16}
          aria-hidden="true"
          className={css.avatarPlaceholder}
        />
      )}
    </span>
  );
}

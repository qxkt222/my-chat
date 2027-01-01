// shell/SecondaryWindowHost.tsx — 次级窗口宿主（game-<id> 独立游戏窗口 / secondary-<x> / pip-<id> 画中画）。
// 窗口 label 前缀与 capabilities/default.json（windows: main, game-*, secondary-*, pip-*）对齐；
// 次级窗口与主窗口共享同一 kernel/host 服务（AppServices），只渲染单个面板 + 自己的标题条。
// W7-A：新增 detectSecondaryLaunch（主窗口壳把 `#/games?play=snake&standalone=1` / `#/video?mini=<id>`
//       深链转成 host.window.openSecondary 调用并回到对应面板根路由）；纯函数，便于单测。

import { useMemo, type ReactNode } from "react";
import { useAppServices } from "@/app/services";
import { buildHash, type RouteLocation } from "@/app/router/hashRouter";
import { useT } from "@/lib/i18n";
import { PanelHost } from "@/panels/host";
import css from "./shell.module.css";

export type WindowKind = "main" | "secondary" | "game" | "pip";

/** 由 Tauri 窗口 label 判断窗口种类（null / "main" → main）。 */
export function classifyWindowLabel(label: string | null | undefined): WindowKind {
  if (label === null || label === undefined || label === "" || label === "main") return "main";
  if (label.startsWith("pip-")) return "pip";
  if (label.startsWith("game-")) return "game";
  if (label.startsWith("secondary-")) return "secondary";
  return "secondary";
}

/** 读取当前 Tauri 窗口 label；非 Tauri 环境返回 null。 */
export function currentWindowLabel(): string | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  const internals = w["__TAURI_INTERNALS__"];
  if (typeof internals !== "object" || internals === null) return null;
  try {
    const meta = (internals as { metadata?: { currentWindow?: { label?: unknown } } }).metadata;
    const label = meta?.currentWindow?.label;
    return typeof label === "string" ? label : null;
  } catch {
    return null;
  }
}

export interface SecondaryWindowHostProps {
  label: string | null;
  route: RouteLocation;
}

/** 次级窗口内容：标题条（窗口名 + 关闭按钮）+ 面板宿主。 */
export function SecondaryWindowHost({ label, route }: SecondaryWindowHostProps): ReactNode {
  const t = useT();
  const services = useAppServices();
  const { registry, runtime, host, navigate, i18n, onErrorReport } = services;
  const kind = classifyWindowLabel(label);
  const params = useMemo(() => new URLSearchParams(route.params), [route]);
  const titleKey =
    kind === "pip"
      ? "shells.secondary.pip"
      : kind === "game"
        ? "shells.secondary.game"
        : "shells.secondary.unavailable";
  const title = kind === "secondary" ? route.panelId : t(titleKey);

  return (
    <div className={css.secondary} data-testid="secondary-window" data-window-kind={kind}>
      <div className={css.secondaryBar}>
        <span data-testid="secondary-title">{title}</span>
        <button
          type="button"
          className={css.chip}
          onClick={() => {
            void host.window.closeSelf().catch(() => undefined);
          }}
          data-testid="secondary-close"
        >
          {t("shells.secondary.closeSelf")}
        </button>
      </div>
      <div className={css.secondaryBody}>
        <PanelHost
          panelId={route.panelId}
          params={params}
          navigate={navigate}
          registry={registry}
          kernel={runtime.client}
          host={host}
          i18n={i18n}
          {...(onErrorReport === undefined ? {} : { onErrorReport })}
        />
      </div>
    </div>
  );
}

// ── 次级窗口深链（主窗口壳调用）────────────────────────────────────────────

export type SecondaryLaunchKind = "game" | "pip";

export interface SecondaryLaunch {
  kind: SecondaryLaunchKind;
  /** Tauri 窗口 label（game-<id> / pip-<id>；满足 capabilities 的 game- 与 pip- 前缀）。 */
  label: string;
  /** 次级窗口加载的 hash 路由（保留 standalone/mini 参数）。 */
  hash: string;
  width: number;
  height: number;
  title: string;
  /** 主窗口随后 replace 到的路由（去掉触发参数，避免重复开窗）。 */
  redirectHash: string;
}

export const GAME_WINDOW_SIZE = { width: 1024, height: 768 } as const;
export const PIP_WINDOW_SIZE = { width: 480, height: 300 } as const;

/** 把任意 id 净化成 Tauri label 安全片段（[A-Za-z0-9_-]，≤32 字符，非空）。 */
export function sanitizeLabelPart(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned === "" ? "window" : cleaned;
}

/**
 * 判断当前路由是否是「开次级窗口」的深链（FC-13）：
 *   · `#/games?play=<id>&standalone=1` → label `game-<play|window>`，hash 原样，主窗口回 `#/games`；
 *   · `#/video?mini=<id>` → label `pip-<id>`，hash 原样，主窗口回 `#/video`。
 * 其余路由返回 null。
 */
export function detectSecondaryLaunch(
  route: Pick<RouteLocation, "panelId" | "params">
): SecondaryLaunch | null {
  const params = route.params;
  if (route.panelId === "games" && params["standalone"] === "1") {
    const play = params["play"] ?? "";
    const label = `game-${sanitizeLabelPart(play === "" ? "window" : play)}`;
    return {
      kind: "game",
      label,
      hash: buildHash("games", params),
      ...GAME_WINDOW_SIZE,
      title: play === "" ? "games" : `games · ${play}`,
      redirectHash: buildHash("games"),
    };
  }
  if (route.panelId === "video" && params["mini"] !== undefined && params["mini"] !== "") {
    const mini = params["mini"];
    const label = `pip-${sanitizeLabelPart(mini)}`;
    return {
      kind: "pip",
      label,
      hash: buildHash("video", params),
      ...PIP_WINDOW_SIZE,
      title: `pip · ${mini}`,
      redirectHash: buildHash("video"),
    };
  }
  return null;
}

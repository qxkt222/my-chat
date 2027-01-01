// games/ui/KeymapEditor.tsx — 键位映射编辑（契约 docs/games-contract.md §4 / §8.3；0.6.0 W7-B 适配）
//
// 列出 meta.controls 的动作与当前有效键位；点击「改键」进入录制态：
// 下一次 keydown（忽略纯修饰键）即设为该动作的新键位，Esc 取消录制。
// 录制监听挂在 window 捕获阶段并 stopImmediatePropagation，避免游戏容器收到。
// 0.6.0：键位读写/文案经注入的 `services`（GameShellServices），不再 import 旧 store / i18n。

import { useEffect, useState, useSyncExternalStore } from "react";
import { formatKeyLabel, mergeKeymap, normalizeKey } from "@/games/keymap";
import type { GameMeta } from "@/games/types";
import { Button } from "@/ui/legacy-compat";
import type { GameShellServices } from "./services";

export interface KeymapEditorProps {
  meta: GameMeta;
  gameId: string;
  services: GameShellServices;
  onClose: () => void;
}

const MODIFIER_KEYS = ["Shift", "Control", "Alt", "Meta"];

export function KeymapEditor({ meta, gameId, services, onClose }: KeymapEditorProps) {
  const t = services.t;
  const keybinds = useSyncExternalStore(
    services.subscribe,
    () => services.getKeybinds(gameId),
    () => services.getKeybinds(gameId)
  );
  const [recording, setRecording] = useState<string | null>(null);
  const actions = Object.keys(meta.controls);
  const effective = mergeKeymap(meta.controls, keybinds);

  useEffect(() => {
    if (recording === null) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (MODIFIER_KEYS.includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.key === "Escape") {
        setRecording(null);
        return;
      }
      services.setKeybind(gameId, recording, [normalizeKey(e.key)]);
      setRecording(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, gameId, services]);

  const resetAll = (): void => {
    services.resetKeybinds(gameId);
    setRecording(null);
  };

  return (
    <div className="flex flex-col gap-sp-2" data-testid="keymap-editor-panel">
      <h4 className="text-fs-13 font-semibold text-ink">{t("games.keymapTitle")}</h4>
      <p className="text-fs-11 leading-lh-body text-ink-mute">{t("games.keymapHint")}</p>
      <div className="flex flex-col gap-sp-1">
        {actions.map((action) => {
          const keys = effective[action] ?? [];
          const isRecording = recording === action;
          return (
            <div key={action} className="flex items-center justify-between gap-sp-2 text-fs-12">
              <span className="truncate text-ink-dim">{t(`games.action.${action}`)}</span>
              <div className="flex shrink-0 items-center gap-sp-1">
                {isRecording ? (
                  <span
                    data-testid={`recording-${action}`}
                    className="text-fs-11 font-medium text-blue-600"
                  >
                    {t("games.keymapPress")}
                  </span>
                ) : (
                  <kbd
                    data-testid={`keys-${action}`}
                    className="rounded-[var(--radius-xs)] border border-line bg-surface-2 px-sp-1 font-mono text-fs-11 text-ink"
                  >
                    {keys.map(formatKeyLabel).join(" / ")}
                  </kbd>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`rebind-${action}`}
                  onClick={() => setRecording(action)}
                >
                  {t("games.rebind")}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-end gap-sp-2 pt-sp-1">
        <Button size="sm" variant="ghost" data-testid="keymap-reset" onClick={resetAll}>
          {t("games.keymapReset")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          data-testid="keymap-done"
          onClick={() => {
            setRecording(null);
            onClose();
          }}
        >
          {t("games.action.confirm")}
        </Button>
      </div>
    </div>
  );
}

// panels/settings/ShortcutsPage.tsx — 快捷键页：列出默认键位（旧 8 条面板键 + 壳键）与用户覆盖（mychat_shell.keymap，
// 经 W7-A uiServices.getKeymapOverrides/setKeyBinding/resetKeyBinding + describeBindings/findKeymapConflicts 语义）。
// 校验：非法组合/冲突由 shell/keymap.editKeymapOverride 拒绝并返回错误；解绑 = 保存空组合。
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button, Input } from "@/ui/primitives";
import { DEFAULT_KEYBINDINGS, findKeymapConflicts, normalizeCombo } from "@/shell/keymap";
import { uiServices } from "@/shell/ui-services";
import { shortcutActionKey } from "./logic";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface ShortcutsPageProps {
  t: SettingsT;
}

function labelOf(binding: (typeof DEFAULT_KEYBINDINGS)[number], t: SettingsT): string {
  if (binding.action === "panel.navigate") {
    return t("panel.settings.shortcuts.action.panel", { panel: binding.panelId ?? "" });
  }
  if (binding.action === "pinned.navigate") {
    return t("panel.settings.shortcuts.action.pinned", { slot: binding.slot ?? 0 });
  }
  return t(shortcutActionKey(binding.action, binding.panelId, binding.slot));
}

export function ShortcutsPage({ t }: ShortcutsPageProps): ReactNode {
  const [overrides, setOverrides] = useState<Record<string, string>>(() =>
    uiServices.getKeymapOverrides()
  );
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");

  const conflicts = useMemo(() => findKeymapConflicts(overrides), [overrides]);

  const currentCombo = useCallback(
    (id: string, defaultKeys: string): string => {
      if (Object.prototype.hasOwnProperty.call(overrides, id)) {
        const custom = overrides[id] ?? "";
        return custom === "" ? "" : normalizeCombo(custom);
      }
      return normalizeCombo(defaultKeys);
    },
    [overrides]
  );

  const clearRowError = useCallback((id: string): void => {
    setErrors((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleSave = useCallback(
    (id: string, defaultKeys: string): void => {
      setMessage("");
      const hasInput = Object.prototype.hasOwnProperty.call(inputs, id);
      const value = hasInput ? (inputs[id] ?? "") : currentCombo(id, defaultKeys);
      const result = uiServices.setKeyBinding(id, value);
      if (result.ok) {
        setOverrides({ ...result.overrides });
        setInputs((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        clearRowError(id);
        const shown =
          value.trim() === "" ? t("panel.settings.shortcuts.unbound") : normalizeCombo(value);
        setMessage(t("panel.settings.shortcuts.saved", { id, keys: shown }));
        return;
      }
      let text: string;
      if (result.error === "unknown-binding") {
        text = t("panel.settings.shortcuts.error.unknown-binding", { id });
      } else if (result.error === "conflict") {
        text = t("panel.settings.shortcuts.error.conflict", {
          with: (result.conflictWith ?? []).join(", "),
        });
      } else {
        text = t("panel.settings.shortcuts.error.invalid-combo");
      }
      setErrors((prev) => ({ ...prev, [id]: text }));
    },
    [clearRowError, currentCombo, inputs, t]
  );

  const handleReset = useCallback(
    (id: string): void => {
      const next = uiServices.resetKeyBinding(id);
      setOverrides({ ...next });
      setInputs((prev) => {
        const nextInputs = { ...prev };
        delete nextInputs[id];
        return nextInputs;
      });
      clearRowError(id);
      setMessage(t("panel.settings.shortcuts.resetDone", { id }));
    },
    [clearRowError, t]
  );

  return (
    <div className={css.body} data-testid="settings-page-shortcuts">
      <p className={css.hint}>{t("panel.settings.shortcuts.desc")}</p>
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="settings-shortcuts-message"
        >
          <span>{message}</span>
        </div>
      )}
      <div data-testid="shortcut-conflicts">
        {conflicts.length === 0 ? (
          <span className={css.badge} data-tone="ok" data-testid="shortcut-no-conflicts">
            {t("panel.settings.shortcuts.noConflicts")}
          </span>
        ) : (
          <ul className={css.list}>
            {conflicts.map((c) => (
              <li key={c.keys} className={css.notice} data-kind="warn" role="alert">
                <span>
                  {t("panel.settings.shortcuts.conflicts", { keys: c.keys, ids: c.ids.join(", ") })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <section className={css.section} data-testid="shortcut-list">
        <ul className={css.list}>
          {DEFAULT_KEYBINDINGS.map((binding) => {
            const combo = currentCombo(binding.id, binding.keys);
            const overridden = Object.prototype.hasOwnProperty.call(overrides, binding.id);
            const rowError = errors[binding.id];
            return (
              <li
                key={binding.id}
                className={css.listItem}
                data-testid={`shortcut-row-${binding.id}`}
              >
                <span className={css.listMain}>
                  <span className={css.text}>{labelOf(binding, t)}</span>
                  <span className={`${css.hint} ${css.mono}`}>{binding.id}</span>
                </span>
                <span className={css.row}>
                  <span
                    className={css.badge}
                    data-tone={combo === "" ? "warn" : undefined}
                    data-testid={`shortcut-keys-${binding.id}`}
                  >
                    {combo === "" ? t("panel.settings.shortcuts.unbound") : combo}
                  </span>
                  {overridden && (
                    <span className={css.badge} data-tone="info">
                      {t("panel.settings.shortcuts.overridden")}
                    </span>
                  )}
                  <span className={css.inlineForm}>
                    <Input
                      className={css.comboInput ?? ""}
                      aria-label={t("panel.settings.shortcuts.newCombo")}
                      placeholder={t("panel.settings.shortcuts.newCombo")}
                      data-testid={`shortcut-input-${binding.id}`}
                      value={inputs[binding.id] ?? combo}
                      onChange={(e) => {
                        const value = e.target.value;
                        setInputs((prev) => ({ ...prev, [binding.id]: value }));
                      }}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid={`shortcut-save-${binding.id}`}
                      onClick={() => {
                        handleSave(binding.id, binding.keys);
                      }}
                    >
                      {t("panel.settings.shortcuts.save")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`shortcut-reset-${binding.id}`}
                      disabled={!overridden}
                      onClick={() => {
                        handleReset(binding.id);
                      }}
                    >
                      {t("panel.settings.shortcuts.reset")}
                    </Button>
                  </span>
                </span>
                {rowError !== undefined && (
                  <span
                    className={css.hint}
                    role="alert"
                    data-testid={`shortcut-error-${binding.id}`}
                  >
                    {rowError}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

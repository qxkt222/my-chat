// panels/simulate/StatePanels.tsx — 世界状态 / 状态表 / 事件时间线面板（W8-C）。
// 草稿只在用户编辑且未保存时保留；外部更新（轮后 kernel-sim / 手动同步写回）在未 dirty 时自动同步进草稿。
// 保存走 chat.sim.patchConversation（只改 worldState / stateTable / timeline，不动其它字段）。

import { useState, type ReactNode } from "react";
import { BookOpen, RefreshCw, ScrollText, Save, X } from "lucide-react";
import { cleanStateTable } from "./logic";
import type { SimConversation, SimTimelineEntry } from "./types";
import type { SimController } from "./useSimulate";
import css from "./simulate.module.css";

type Row = [string, string];

export interface StatePanelsProps {
  c: SimController;
  conv: SimConversation;
}

/**
 * 草稿策略（无 effect，满足 react-hooks v7）：草稿为 null 时跟随外部记录（轮后同步 / 手动同步写回自动反映）；
 * 用户一旦编辑即持有草稿（外部更新不覆盖未保存编辑）；保存成功后草稿清空、重新跟随记录。
 * 组件由父级以 key=conv.sessionId 挂载——切换推演即重置草稿。
 */
export function StatePanels({ c, conv }: StatePanelsProps): ReactNode {
  const { t } = c;
  const disabled = c.readOnly || conv.archived;

  const [wsEdit, setWsEdit] = useState<string | null>(null);
  const wsValue = wsEdit ?? conv.worldState;
  const wsDirty = wsEdit !== null && wsEdit.trim() !== conv.worldState;

  const [tableEdit, setTableEdit] = useState<Row[] | null>(null);
  const rows = tableEdit ?? Object.entries(conv.stateTable);
  const tableDirty = tableEdit !== null;
  const [saving, setSaving] = useState(false);
  const [tlTime, setTlTime] = useState("");
  const [tlEvent, setTlEvent] = useState("");

  const saveWorldState = async (): Promise<void> => {
    if (saving || !wsDirty) return;
    setSaving(true);
    const ok = await c.saveWorldState(wsValue);
    setSaving(false);
    if (ok) setWsEdit(null);
  };

  const saveTable = async (): Promise<void> => {
    if (saving || !tableDirty) return;
    setSaving(true);
    const ok = await c.saveStateTable(cleanStateTable(rows));
    setSaving(false);
    if (ok) setTableEdit(null);
  };

  const addTimeline = (): void => {
    if (tlEvent.trim() === "") return;
    const time = tlTime;
    const event = tlEvent;
    setTlTime("");
    setTlEvent("");
    void c.addTimelineEntry(time, event);
  };

  const updateRows = (next: (prev: Row[]) => Row[]): void => {
    setTableEdit((prev) => next(prev ?? Object.entries(conv.stateTable)));
  };

  const updateRow = (index: number, part: 0 | 1, value: string): void => {
    updateRows((prev) =>
      prev.map((row, i) => (i === index ? (part === 0 ? [value, row[1]] : [row[0], value]) : row))
    );
  };

  const timeline: SimTimelineEntry[] = conv.timeline;

  return (
    <div className={css.statePanels} data-testid="sim-state-panels">
      {c.showState && (
        <section className={css.stateCol} data-testid="sim-state-col">
          <header className={css.panelHead}>
            <BookOpen className={css.iconSm} aria-hidden="true" />
            <h3 className={css.panelTitle}>{t("panel.simulate.state.title")}</h3>
            <span className={css.chip}>{t(`panel.simulate.stateMode.${conv.stateMode}`)}</span>
            {conv.stateSyncDue && (
              <span className={css.dueBadge} data-testid="sim-due-state">
                {t("panel.simulate.due.state")}
              </span>
            )}
            <div className={css.spacer} />
            {conv.stateSyncDue && (
              <button
                type="button"
                className={css.button}
                data-testid="sim-sync-button"
                title={t("panel.simulate.topbar.syncHint")}
                disabled={c.syncing || disabled}
                onClick={() => {
                  void c.syncStateNow();
                }}
              >
                <RefreshCw className={css.iconSm} aria-hidden="true" />
                {c.syncing ? t("panel.simulate.action.syncing") : t("panel.simulate.topbar.sync")}
              </button>
            )}
          </header>

          {conv.stateMode === "text" && (
            <div className={css.stateBody}>
              <textarea
                className={css.textarea}
                data-testid="sim-ws-input"
                rows={4}
                value={wsValue}
                disabled={disabled}
                placeholder={t("panel.simulate.state.worldStatePlaceholder")}
                onChange={(e) => {
                  setWsEdit(e.target.value);
                }}
              />
              <div className={css.rowEnd}>
                <button
                  type="button"
                  className={css.buttonPrimary}
                  data-testid="sim-ws-save"
                  disabled={saving || disabled || !wsDirty}
                  onClick={() => {
                    void saveWorldState();
                  }}
                >
                  <Save className={css.iconSm} aria-hidden="true" />
                  {saving ? t("panel.simulate.action.saving") : t("panel.simulate.state.save")}
                </button>
              </div>
            </div>
          )}

          {conv.stateMode === "table" && (
            <div className={css.stateBody}>
              {rows.length === 0 && (
                <p className={css.hint} data-testid="sim-table-empty">
                  {t("panel.simulate.state.tableEmpty")}
                </p>
              )}
              <div className={css.tableRows}>
                {rows.map(([key, value], i) => (
                  <div key={i} className={css.tableRow}>
                    <input
                      className={css.inputKey}
                      data-testid={`sim-table-key-${i}`}
                      value={key}
                      disabled={disabled}
                      placeholder={t("panel.simulate.state.tableKey")}
                      aria-label={t("panel.simulate.state.tableKey")}
                      onChange={(e) => {
                        updateRow(i, 0, e.target.value);
                      }}
                    />
                    <input
                      className={css.inputValue}
                      data-testid={`sim-table-value-${i}`}
                      value={value}
                      disabled={disabled}
                      placeholder={t("panel.simulate.state.tableValue")}
                      aria-label={t("panel.simulate.state.tableValue")}
                      onChange={(e) => {
                        updateRow(i, 1, e.target.value);
                      }}
                    />
                    <button
                      type="button"
                      className={css.iconButton}
                      data-testid={`sim-table-remove-${i}`}
                      title={t("panel.simulate.state.tableRemove")}
                      aria-label={t("panel.simulate.state.tableRemove")}
                      disabled={disabled}
                      onClick={() => {
                        updateRows((prev) => prev.filter((_, j) => j !== i));
                      }}
                    >
                      <X className={css.iconSm} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <div className={css.rowGap}>
                <button
                  type="button"
                  className={css.button}
                  data-testid="sim-table-add"
                  disabled={disabled}
                  onClick={() => {
                    updateRows((prev) => [...prev, ["", ""]]);
                  }}
                >
                  + {t("panel.simulate.state.tableAdd")}
                </button>
                <button
                  type="button"
                  className={css.buttonPrimary}
                  data-testid="sim-table-save"
                  disabled={saving || disabled || !tableDirty}
                  onClick={() => {
                    void saveTable();
                  }}
                >
                  <Save className={css.iconSm} aria-hidden="true" />
                  {saving ? t("panel.simulate.action.saving") : t("panel.simulate.state.save")}
                </button>
              </div>
            </div>
          )}

          {conv.stateMode === "none" && (
            <p className={css.hint} data-testid="sim-state-none">
              {t("panel.simulate.state.none")}
            </p>
          )}
        </section>
      )}

      {c.showTimeline && (
        <section className={css.timelineCol} data-testid="sim-timeline-col">
          <header className={css.panelHead}>
            <ScrollText className={css.iconSm} aria-hidden="true" />
            <h3 className={css.panelTitle}>{t("panel.simulate.timeline.title")}</h3>
            <span className={css.countBadge}>{timeline.length}</span>
          </header>
          <div className={css.timelineList} data-testid="sim-tl-list">
            {timeline.length === 0 && (
              <p className={css.hint} data-testid="sim-tl-empty">
                {t("panel.simulate.timeline.empty")}
              </p>
            )}
            {[...timeline].reverse().map((entry, ri) => {
              const idx = timeline.length - 1 - ri;
              const kind = entry.kind ?? "event";
              return (
                <div
                  key={idx}
                  className={css.tlRow}
                  data-kind={kind}
                  data-testid={`sim-tl-item-${idx}`}
                  title={kind === "event" ? undefined : t(`panel.simulate.timeline.kind.${kind}`)}
                >
                  <span className={css.tlMarker} aria-hidden="true">
                    {kind === "milestone" ? "★" : kind === "log" ? "·" : ""}
                  </span>
                  <span className={css.tlTime}>{entry.time !== "" ? entry.time : "—"}</span>
                  <span className={css.tlEvent}>{entry.event}</span>
                  <button
                    type="button"
                    className={css.iconButton}
                    data-testid={`sim-tl-remove-${idx}`}
                    title={t("panel.simulate.timeline.remove")}
                    aria-label={t("panel.simulate.timeline.remove")}
                    disabled={disabled}
                    onClick={() => {
                      void c.removeTimelineEntry(idx);
                    }}
                  >
                    <X className={css.iconSm} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          <div className={css.tlAddRow}>
            <input
              className={css.inputTime}
              data-testid="sim-tl-time"
              value={tlTime}
              disabled={disabled}
              placeholder={t("panel.simulate.timeline.time")}
              aria-label={t("panel.simulate.timeline.time")}
              onChange={(e) => {
                setTlTime(e.target.value);
              }}
            />
            <input
              className={css.inputValue}
              data-testid="sim-tl-event"
              value={tlEvent}
              disabled={disabled}
              placeholder={t("panel.simulate.timeline.event")}
              aria-label={t("panel.simulate.timeline.event")}
              onChange={(e) => {
                setTlEvent(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addTimeline();
                }
              }}
            />
            <button
              type="button"
              className={css.button}
              data-testid="sim-tl-add"
              disabled={disabled || tlEvent.trim() === ""}
              onClick={addTimeline}
            >
              + {t("panel.simulate.timeline.add")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

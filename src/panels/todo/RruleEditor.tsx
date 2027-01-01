// panels/todo/RruleEditor.tsx — 重复规则（RRULE）编辑器 + 接下来 3 期预览（W9-B）。
// 表单变化经 onChange 回写 Inspector 草稿；预览用本面板 logic.ts 的 RRULE 引擎（与 kernel-todo 同语义）实时计算。

import type { ReactNode } from "react";
import {
  RRULE_DAY_CODES,
  buildRRule,
  formatDateTime,
  nextOccurrences,
  rruleWeekdayLabelKey,
  type RruleForm,
  type TodoT,
} from "./logic";
import css from "./todo.module.css";

export interface RruleEditorProps {
  t: TodoT;
  form: RruleForm;
  onChange: (next: RruleForm) => void;
  /** 现有任务的截止时间（预览锚点；null = 以当前时间为锚点）。 */
  dueAt: string | null;
  disabled?: boolean;
}

const FREQ_OPTIONS: readonly { value: RruleForm["freq"]; labelKey: string }[] = [
  { value: "none", labelKey: "panels.todo.rrule.freq.none" },
  { value: "DAILY", labelKey: "panels.todo.rrule.freq.daily" },
  { value: "WEEKLY", labelKey: "panels.todo.rrule.freq.weekly" },
  { value: "MONTHLY", labelKey: "panels.todo.rrule.freq.monthly" },
  { value: "YEARLY", labelKey: "panels.todo.rrule.freq.yearly" },
  { value: "custom", labelKey: "panels.todo.rrule.freq.custom" },
];

function previewBase(dueAt: string | null): number {
  const nowMs = Date.now();
  if (dueAt === null) return nowMs;
  const dueMs = Date.parse(dueAt);
  if (!Number.isFinite(dueMs)) return nowMs;
  return Math.max(dueMs, nowMs);
}

export function RruleEditor(props: RruleEditorProps): ReactNode {
  const { t, form, onChange, dueAt } = props;
  const disabled = props.disabled === true;
  const built = buildRRule(form);
  const preview =
    built.ok && built.rrule !== null
      ? nextOccurrences(built.rrule, previewBase(dueAt), 3, {
          anchor: dueAt !== null && Number.isFinite(Date.parse(dueAt)) ? dueAt : null,
        })
      : [];
  const isStructured =
    form.freq === "DAILY" ||
    form.freq === "WEEKLY" ||
    form.freq === "MONTHLY" ||
    form.freq === "YEARLY";

  const toggleDay = (day: number): void => {
    const next = form.byDay.includes(day)
      ? form.byDay.filter((d) => d !== day)
      : [...form.byDay, day].sort((a, b) => a - b);
    onChange({ ...form, byDay: next });
  };

  return (
    <div className={css.rrule} data-testid="rrule-editor">
      <div className={css.field}>
        <span className={css.label}>{t("panels.todo.rrule.freqLabel")}</span>
        <select
          className={css.select}
          data-testid="rrule-freq"
          value={form.freq}
          disabled={disabled}
          onChange={(e) => {
            onChange({ ...form, freq: e.target.value as RruleForm["freq"] });
          }}
        >
          {FREQ_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {t(opt.labelKey)}
            </option>
          ))}
        </select>
      </div>

      {isStructured ? (
        <>
          <div className={css.fieldRow}>
            <label className={css.field}>
              <span className={css.label}>{t("panels.todo.rrule.interval")}</span>
              <input
                className={css.input}
                type="number"
                min={1}
                max={999}
                data-testid="rrule-interval"
                value={form.interval}
                disabled={disabled}
                onChange={(e) => {
                  onChange({ ...form, interval: e.target.value });
                }}
              />
            </label>
            <label className={css.field}>
              <span className={css.label}>{t("panels.todo.rrule.count")}</span>
              <input
                className={css.input}
                type="number"
                min={1}
                max={100000}
                placeholder={t("panels.todo.rrule.countPlaceholder")}
                data-testid="rrule-count"
                value={form.count}
                disabled={disabled}
                onChange={(e) => {
                  onChange({ ...form, count: e.target.value });
                }}
              />
            </label>
          </div>

          {form.freq === "WEEKLY" ? (
            <div className={css.field}>
              <span className={css.label}>{t("panels.todo.rrule.byDay")}</span>
              <div
                className={css.dayToggles}
                role="group"
                aria-label={t("panels.todo.rrule.byDay")}
              >
                {RRULE_DAY_CODES.map((code, day) => {
                  const active = form.byDay.includes(day);
                  return (
                    <button
                      key={code}
                      type="button"
                      className={css.dayToggle}
                      data-active={active ? "true" : "false"}
                      aria-pressed={active}
                      data-testid={`rrule-day-${day}`}
                      disabled={disabled}
                      onClick={() => {
                        toggleDay(day);
                      }}
                    >
                      {t(rruleWeekdayLabelKey(day))}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {form.freq === "MONTHLY" || form.freq === "YEARLY" ? (
            <label className={css.field}>
              <span className={css.label}>{t("panels.todo.rrule.byMonthDay")}</span>
              <input
                className={css.input}
                type="text"
                placeholder={t("panels.todo.rrule.byMonthDayPlaceholder")}
                data-testid="rrule-monthday"
                value={form.byMonthDay}
                disabled={disabled}
                onChange={(e) => {
                  onChange({ ...form, byMonthDay: e.target.value });
                }}
              />
            </label>
          ) : null}

          {form.freq === "YEARLY" ? (
            <label className={css.field}>
              <span className={css.label}>{t("panels.todo.rrule.byMonth")}</span>
              <input
                className={css.input}
                type="text"
                placeholder={t("panels.todo.rrule.byMonthPlaceholder")}
                data-testid="rrule-month"
                value={form.byMonth}
                disabled={disabled}
                onChange={(e) => {
                  onChange({ ...form, byMonth: e.target.value });
                }}
              />
            </label>
          ) : null}
        </>
      ) : null}

      {form.freq === "custom" ? (
        <label className={css.field}>
          <span className={css.label}>{t("panels.todo.rrule.customLabel")}</span>
          <input
            className={css.input}
            type="text"
            placeholder="FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10"
            data-testid="rrule-custom"
            value={form.custom}
            disabled={disabled}
            onChange={(e) => {
              onChange({ ...form, custom: e.target.value });
            }}
          />
        </label>
      ) : null}

      {!built.ok ? (
        <p className={css.errorText} role="alert" data-testid="rrule-error">
          {t(built.errorKey ?? "panels.todo.rrule.errCustom")}
        </p>
      ) : built.rrule !== null ? (
        <div className={css.rrulePreview} data-testid="rrule-preview">
          <span className={css.label}>
            {t("panels.todo.rrule.previewTitle", { rule: built.rrule })}
          </span>
          {preview.length > 0 ? (
            <ul className={css.rrulePreviewList}>
              {preview.map((iso) => (
                <li key={iso} className={css.rrulePreviewItem} data-testid="rrule-preview-item">
                  {formatDateTime(iso)}
                </li>
              ))}
            </ul>
          ) : (
            <p className={css.hint} data-testid="rrule-preview-empty">
              {t("panels.todo.rrule.previewNone")}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

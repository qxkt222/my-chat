// panels/todo/CalendarView.tsx — 中栏月历网格（W9-B）：周一起始 6×7，按截止日排布未完成任务；
// 点任务条选中 → Inspector；上一月/下一月/回到本月。

import { useState, type ReactNode } from "react";
import { WEEKDAY_HEADER_KEYS, buildMonthGrid, stepMonth } from "./logic";
import type { TodoController } from "./useTodo";
import css from "./todo.module.css";

export interface CalendarViewProps {
  c: TodoController;
}

export function CalendarView({ c }: CalendarViewProps): ReactNode {
  const { t } = c;
  const now = new Date();
  const [cursor, setCursor] = useState<{ year: number; month: number }>(() => ({
    year: now.getFullYear(),
    month: now.getMonth(),
  }));
  const grid = buildMonthGrid(cursor.year, cursor.month, c.tasks, now);

  const go = (delta: number): void => {
    setCursor((prev) => stepMonth(prev.year, prev.month, delta));
  };

  return (
    <div className={css.calendar} data-testid="calendar-view">
      <div className={css.calendarBar}>
        <button
          type="button"
          className={css.button}
          data-testid="cal-prev"
          onClick={() => {
            go(-1);
          }}
        >
          {t("panels.todo.cal.prev")}
        </button>
        <span className={css.calendarTitle} data-testid="cal-title">
          {t("panels.todo.cal.monthTitle", { year: cursor.year, month: cursor.month + 1 })}
        </span>
        <button
          type="button"
          className={css.button}
          data-testid="cal-today"
          onClick={() => {
            const d = new Date();
            setCursor({ year: d.getFullYear(), month: d.getMonth() });
          }}
        >
          {t("panels.todo.cal.today")}
        </button>
        <button
          type="button"
          className={css.button}
          data-testid="cal-next"
          onClick={() => {
            go(1);
          }}
        >
          {t("panels.todo.cal.next")}
        </button>
      </div>
      <div className={css.calendarGrid} role="grid" aria-label={t("panels.todo.cal.label")}>
        {WEEKDAY_HEADER_KEYS.map((key) => (
          <div key={key} className={css.calWeekday} role="columnheader">
            {t(key)}
          </div>
        ))}
        {grid.weeks.map((week, wi) =>
          week.map((day) => (
            <div
              key={day.key}
              className={css.calDay}
              role="gridcell"
              data-testid={`cal-day-${day.key}`}
              data-week={wi}
              data-in-month={day.inMonth ? "true" : "false"}
              data-today={day.isToday ? "true" : "false"}
            >
              <span className={css.calDayNum}>{day.day}</span>
              {day.tasks.slice(0, 3).map((task) => (
                <button
                  key={task.id}
                  type="button"
                  className={css.calChip}
                  data-testid={`cal-chip-${task.id}`}
                  data-priority={task.priority}
                  title={task.title}
                  onClick={() => {
                    c.select(task.id);
                  }}
                >
                  {task.title}
                </button>
              ))}
              {day.tasks.length > 3 ? (
                <span className={css.calMore} data-testid={`cal-more-${day.key}`}>
                  {t("panels.todo.cal.more", { n: day.tasks.length - 3 })}
                </span>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

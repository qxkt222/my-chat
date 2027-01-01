// ui/kit/QuestionCard.tsx — 提问卡（FR-AGENT-1：DSH `userQuestions` 由壳内 QuestionCard 作为 answerer 应答）。
// 支持单选 / 多选 / 自由填写；answered 后只读展示。纯展示 + 回调（回执由聊天面板经 mux `$events/result` 发出）。

import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { useT } from "@/lib/i18n";
import { Button } from "@/ui/primitives";
import css from "./kit.module.css";

export interface QuestionOption {
  value: string;
  label: string;
  description?: string;
}

export interface QuestionInput {
  id: string;
  /** 可选的短标题（分组用）。 */
  header?: string;
  question: string;
  options?: QuestionOption[];
  /** 多选（缺省单选）。 */
  multiple?: boolean;
  /** 允许自由填写（无选项时总是允许）。 */
  allowFreeText?: boolean;
  /** 必答（缺省 true）。 */
  required?: boolean;
}

export interface QuestionAnswer {
  questionId: string;
  selected: string[];
  freeText?: string;
}

export interface QuestionCardProps {
  question: QuestionInput;
  /** 已提交的回答（answered = true 时展示）。 */
  answer?: QuestionAnswer;
  /** 不可交互（已提交或上下文失效）。 */
  disabled?: boolean;
  onSubmit?: (answer: QuestionAnswer) => void;
  /** 提供时显示「跳过」（非必答或用询问方允许跳过时）。 */
  onSkip?: () => void;
  className?: string;
  testId?: string;
}

export function QuestionCard(props: QuestionCardProps): ReactNode {
  const t = useT();
  const { question, answer, disabled = false, onSubmit, onSkip, className, testId } = props;
  const multiple = question.multiple === true;
  const options = question.options ?? [];
  const freeTextAllowed = question.allowFreeText === true || options.length === 0;
  const required = question.required !== false;
  const answered = answer !== undefined;

  const [selected, setSelected] = useState<string[]>(() => answer?.selected ?? []);
  const [freeText, setFreeText] = useState<string>(() => answer?.freeText ?? "");
  const [error, setError] = useState<string | null>(null);

  const toggle = (value: string): void => {
    if (disabled || answered) return;
    setError(null);
    if (multiple) {
      setSelected((prev) =>
        prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value]
      );
    } else {
      setSelected([value]);
    }
  };

  const submit = (): void => {
    if (disabled || answered) return;
    const text = freeText.trim();
    if (required && selected.length === 0 && text === "") {
      setError(t("kit.question.required"));
      return;
    }
    if (question.multiple !== true && selected.length > 1) {
      setSelected([selected[0] ?? ""]);
    }
    const result: QuestionAnswer = {
      questionId: question.id,
      selected: multiple ? selected : selected.slice(0, 1),
      ...(text === "" ? {} : { freeText: text }),
    };
    onSubmit?.(result);
  };

  return (
    <section
      className={clsx(css.questionCard, className)}
      data-answered={answered ? "true" : "false"}
      data-testid={testId ?? "question-card"}
      role="group"
      aria-label={question.header ?? t("kit.question.title")}
    >
      <header className={css.questionHeader}>
        {question.header !== undefined && question.header !== "" && (
          <span className={css.questionHeaderText}>{question.header}</span>
        )}
        <span className={css.questionTitle}>{question.question}</span>
        {answered && (
          <span className={css.questionAnswered} data-testid="question-answered">
            {t("kit.question.answered")}
          </span>
        )}
      </header>

      {options.length > 0 && (
        <div
          className={css.questionOptions}
          role={multiple ? "group" : "radiogroup"}
          aria-label={question.question}
        >
          {options.map((opt) => {
            const checked = selected.includes(opt.value);
            return (
              <label
                key={opt.value}
                className={css.questionOption}
                data-checked={checked ? "true" : "false"}
                data-testid={`question-option-${opt.value}`}
              >
                <input
                  type={multiple ? "checkbox" : "radio"}
                  name={`mc-question-${question.id}`}
                  value={opt.value}
                  checked={checked}
                  disabled={disabled || answered}
                  onChange={() => {
                    toggle(opt.value);
                  }}
                />
                <span className={css.questionOptionBody}>
                  <span className={css.questionOptionLabel}>{opt.label}</span>
                  {opt.description !== undefined && (
                    <span className={css.questionOptionDesc}>{opt.description}</span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {freeTextAllowed && !answered && (
        <textarea
          className={css.questionFreeText}
          data-testid="question-freetext"
          aria-label={t("kit.question.placeholder")}
          placeholder={options.length > 0 ? t("kit.question.other") : t("kit.question.placeholder")}
          value={freeText}
          disabled={disabled}
          rows={2}
          onChange={(event) => {
            setFreeText(event.currentTarget.value);
            setError(null);
          }}
        />
      )}

      {answered && answer.freeText !== undefined && answer.freeText !== "" && (
        <p className={css.questionAnswerText} data-testid="question-answer-freetext">
          {answer.freeText}
        </p>
      )}

      {error !== null && (
        <p className={css.questionError} role="alert" data-testid="question-error">
          {error}
        </p>
      )}

      {!answered && (
        <div className={css.questionActions}>
          {onSkip !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-testid="question-skip"
              onClick={onSkip}
            >
              {t("kit.question.skip")}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={disabled}
            data-testid="question-submit"
            onClick={submit}
          >
            {t("kit.question.submit")}
          </Button>
        </div>
      )}
    </section>
  );
}

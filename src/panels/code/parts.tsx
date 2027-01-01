// panels/code/parts.tsx — 面板内共用的小展示件（错误态统一带内核错误码）。

import type { ReactNode } from "react";
import { ErrorState } from "@/ui/kit";
import type { CodeError } from "./types";
import css from "./code.module.css";

export interface ErrorBoxProps {
  title: string;
  error: CodeError | null;
  testId?: string;
  actions?: ReactNode;
  className?: string;
}

/** 错误态：标题 + 错误码（若内核给出）+ 消息 + 可选操作。 */
export function ErrorBox(props: ErrorBoxProps): ReactNode {
  const { title, error, testId, actions, className } = props;
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  return (
    <ErrorState
      title={title}
      {...(code !== "" ? { code } : {})}
      {...(message !== "" ? { message } : {})}
      {...(actions !== undefined ? { actions } : {})}
      {...(testId !== undefined ? { testId } : {})}
      className={className ?? css.errorStateTight ?? ""}
    />
  );
}

/** 行内错误条（工作区/终端等窄区）：错误码 + 消息。 */
export function InlineError(props: {
  error: CodeError;
  testId: string;
  children?: ReactNode;
}): ReactNode {
  const { error, testId, children } = props;
  return (
    <div className={css.inlineError} role="alert" data-testid={testId} data-code={error.code}>
      {error.code !== "" && (
        <code className={css.errorCode} data-testid={`${testId}-code`}>
          {error.code}
        </code>
      )}
      <span className={css.errorText}>{error.message}</span>
      {children}
    </div>
  );
}

// panels/code/TerminalHost.tsx — xterm.js 薄封装（动态 import @xterm/xterm + addon-fit；懒加载分包）。
// 只负责挂载 Terminal 实例并提供 write 句柄；attach 流由 TerminalView 负责读写帧。
// 动态 import 失败时显示降级提示（不再崩）。测试可 mock 本模块（见 CodePanel.test.tsx）。

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import "@xterm/xterm/css/xterm.css";
import css from "./code.module.css";

export interface TerminalHostHandle {
  write(data: string): void;
  reset(): void;
}

export interface TerminalHostProps {
  /** 只读终端（当前恒为 true：KernelClient 未暴露 mux 上行 send）。 */
  readOnly?: boolean;
  /** 用户键盘输入（只读时不触发）。 */
  onData?: (data: string) => void;
  /** 动态加载失败时的提示文案。 */
  failedLabel?: string;
  testId?: string;
}

export const TerminalHost = forwardRef<TerminalHostHandle, TerminalHostProps>(
  function TerminalHost(props, ref): ReactNode {
    const { readOnly = true, onData, failedLabel, testId } = props;
    const containerRef = useRef<HTMLDivElement | null>(null);
    const termRef = useRef<{ write(data: string): void } | null>(null);
    const pendingRef = useRef<string[]>([]);
    const onDataRef = useRef(onData);
    onDataRef.current = onData;
    const [failed, setFailed] = useState(false);

    useImperativeHandle(
      ref,
      () => ({
        write(data: string): void {
          const term = termRef.current;
          if (term !== null) term.write(data);
          else pendingRef.current.push(data);
        },
        reset(): void {
          pendingRef.current = [];
        },
      }),
      []
    );

    useEffect(() => {
      let cancelled = false;
      let term: { write(data: string): void; dispose(): void } | null = null;
      let dataDisposable: { dispose(): void } | null = null;
      let observer: ResizeObserver | null = null;
      void (async () => {
        try {
          const [{ Terminal }, { FitAddon }] = await Promise.all([
            import("@xterm/xterm"),
            import("@xterm/addon-fit"),
          ]);
          if (cancelled) return;
          const host = containerRef.current;
          if (host === null) return;
          const instance = new Terminal({
            cols: 80,
            rows: 24,
            disableStdin: readOnly,
            cursorBlink: !readOnly,
            scrollback: 1000,
          });
          const fit = new FitAddon();
          instance.loadAddon(fit);
          instance.open(host);
          const safeFit = (): void => {
            try {
              fit.fit();
            } catch {
              // 零尺寸容器（隐藏/未布局）时忽略。
            }
          };
          safeFit();
          dataDisposable = instance.onData((data) => {
            onDataRef.current?.(data);
          });
          if (typeof ResizeObserver !== "undefined") {
            observer = new ResizeObserver(safeFit);
            observer.observe(host);
          }
          term = {
            write: (data: string) => {
              instance.write(data);
            },
            dispose: () => {
              instance.dispose();
            },
          };
          termRef.current = term;
          const pending = pendingRef.current;
          pendingRef.current = [];
          for (const chunk of pending) term.write(chunk);
        } catch {
          if (!cancelled) setFailed(true);
        }
      })();
      return () => {
        cancelled = true;
        observer?.disconnect();
        dataDisposable?.dispose();
        term?.dispose();
        termRef.current = null;
      };
    }, [readOnly]);

    return (
      <div
        className={css.terminalWrap}
        data-testid={testId ?? "code-terminal-host"}
        data-readonly={readOnly ? "true" : "false"}
      >
        <div ref={containerRef} className={css.terminalMount} data-testid="code-terminal-mount" />
        {failed && (
          <p className={css.terminalFallback} role="alert" data-testid="code-terminal-fallback">
            {failedLabel ?? "xterm"}
          </p>
        )}
      </div>
    );
  }
);

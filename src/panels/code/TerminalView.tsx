// panels/code/TerminalView.tsx — 单个终端会话视图：xterm（TerminalHost）+ terminal/attach 输出流。
// 帧：snapshot（screen 序列化基线）/ output（data）/ state（info）/ ack（本面板不发上行，忽略）。
// 只读：KernelClient.stream 只暴露下行，mux 的 item 上行（终端输入/resize）未暴露 → 不发送输入。

import { useEffect, useRef, type ReactNode } from "react";
import type { KernelClient } from "@/kernel/types";
import { rec, str } from "@/panels/chat/conversation";
import * as api from "./api";
import type { CodeT } from "./i18n";
import { errorParts, formatError, normalizeTerminalInfo } from "./logic";
import { TerminalHost, type TerminalHostHandle } from "./TerminalHost";
import type { TerminalInfoView } from "./types";
import css from "./code.module.css";

export interface TerminalViewProps {
  kernel: KernelClient;
  sessionId: string;
  terminalId: string;
  t: CodeT;
  onInfo(info: TerminalInfoView): void;
  onError(message: string): void;
}

export function TerminalView(props: TerminalViewProps): ReactNode {
  const { kernel, sessionId, terminalId, t, onInfo, onError } = props;
  const hostRef = useRef<TerminalHostHandle | null>(null);
  const onInfoRef = useRef(onInfo);
  const onErrorRef = useRef(onError);

  // 回调 ref 在提交后同步（react-hooks/refs 禁止渲染期写 ref）；声明先于 attach effect → 同一提交内先同步再开流。
  useEffect(() => {
    onInfoRef.current = onInfo;
    onErrorRef.current = onError;
  });

  useEffect(() => {
    const ac = new AbortController();
    let live = true;
    void (async () => {
      try {
        for await (const frame of api.attachTerminal(kernel, sessionId, terminalId, ac.signal)) {
          if (!live || ac.signal.aborted) break;
          const f = rec(frame);
          const type = str(f["type"]);
          if (type === "snapshot") {
            const screen = str(f["screen"]);
            if (screen !== null && screen !== "") hostRef.current?.write(screen);
            const info = normalizeTerminalInfo(f["info"]);
            if (info !== null) onInfoRef.current(info);
          } else if (type === "output") {
            const data = str(f["data"]);
            if (data !== null && data !== "") hostRef.current?.write(data);
          } else if (type === "state") {
            const info = normalizeTerminalInfo(f["info"]);
            if (info !== null) onInfoRef.current(info);
          }
        }
      } catch (err) {
        if (live && !ac.signal.aborted) onErrorRef.current(formatError(errorParts(err)));
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [kernel, sessionId, terminalId]);

  return (
    <div
      className={css.terminalView}
      data-testid="code-terminal-view"
      data-terminal-id={terminalId}
    >
      <TerminalHost
        ref={hostRef}
        readOnly
        failedLabel={t("panel.code.terminal.state.failed")}
        testId="code-terminal-host"
      />
      <p className={css.terminalReadOnly} data-testid="code-terminal-readonly-note">
        {t("panel.code.terminal.readOnlyNote")}
      </p>
    </div>
  );
}

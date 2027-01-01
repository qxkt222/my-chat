// panels/mcp/ServerPicker.tsx — 服务器选择条（工具与策略 / 对话白名单页签共用）。
import type { ReactNode } from "react";
import { Pill } from "@/ui/primitives";
import type { McpController } from "./useMcp";
import css from "./mcp.module.css";

export function ServerPicker({
  c,
  testIdPrefix,
}: {
  c: McpController;
  testIdPrefix: string;
}): ReactNode {
  return (
    <div className={css.serverPicker} role="group" aria-label={c.t("panel.mcp.tools.server")}>
      {c.servers.map((server) => (
        <Pill
          key={server.id}
          active={c.activeServerId === server.id}
          onClick={() => {
            c.selectServer(server.id);
          }}
          data-testid={`${testIdPrefix}-${server.id}`}
        >
          {server.name}
        </Pill>
      ))}
    </div>
  );
}

// panels/simulate/index.tsx — 推演面板入口（W8-C）：PanelModule 默认导出（default = SimulatePanel）。
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；消息分片 src/lib/i18n/v6/simulate.ts；
// 数据面只经 PanelProps.kernel 的 `chat/sim.*`（mychat_sim）与 DSH 原生 `session/*`（preset `mychat-sim`）。
import type { ReactNode } from "react";
import type { PanelProps } from "../types";
import { SimulationView } from "./SimulationView";

export function SimulatePanel(props: PanelProps): ReactNode {
  return <SimulationView {...props} />;
}

export default SimulatePanel;

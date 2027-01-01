// panels/memory/MemoryGraphTab.tsx — 「记忆图谱」tab：只读关系图可视化（W8-E）。
// 图谱数据层只读复用 src/lib/memory-graph.ts 的 extractGraph（不改）；节点 = 引号内名称/关系句实体/重复标签，
// 边 = 关系词（宿敌/盟友/好友/…）。渲染为确定性环形布局 SVG（无第三方图库）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/ui/primitives";
import { ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import { MemoryDegradeView } from "./DegradeView";
import type { MemoryT } from "./i18n";
import type { DegradeKind, MemoryErrorInfo, MemoryItem } from "./types";
import css from "./memory.module.css";

export interface MemoryGraphTabProps {
  kernel: KernelClient;
  t: MemoryT;
  /** 最多节点数（缺省 logic.MAX_GRAPH_NODES = 30，与 extractGraph 缺省一致）。 */
  maxNodes?: number;
}

export function MemoryGraphTab({
  kernel,
  t,
  maxNodes = logic.MAX_GRAPH_NODES,
}: MemoryGraphTabProps): ReactNode {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [loadError, setLoadError] = useState<MemoryErrorInfo | null>(null);
  const [degrade, setDegrade] = useState<DegradeKind>(null);
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  const reload = (): void => {
    setStatus("loading");
    setNonce((n) => n + 1);
  };

  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    api.list(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        setMemories(res.memories);
        setStatus("ready");
        setLoadError(null);
        setDegrade((cur) => (cur === "kernel" ? null : cur));
      },
      (err: unknown) => {
        if (stale || seq.current !== mine) return;
        const info = logic.toErrorInfo(err);
        setLoadError(info);
        setDegrade(logic.classifyDegrade(info.code, info.message));
        setStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const graph = useMemo(() => logic.buildMemoryGraph(memories, maxNodes), [memories, maxNodes]);
  const layout = useMemo(() => logic.layoutGraph(graph), [graph]);

  if (degrade === "kernel" && status === "error") {
    return (
      <div className={css.body} data-testid="memory-graph-tab">
        <MemoryDegradeView kind="kernel" t={t} onRetry={reload} testId="memory-degrade-kernel" />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="memory-graph-tab">
      {degrade !== null ? (
        <MemoryDegradeView
          kind={degrade}
          t={t}
          onRetry={reload}
          testId={`memory-degrade-${degrade}`}
        />
      ) : null}

      <div className={css.sectionHeader}>
        <div className={css.header}>
          <h3 className={css.cardTitle}>{t("panel.memory.graph.title")}</h3>
          <p className={css.hint}>{t("panel.memory.graph.subtitle")}</p>
        </div>
        <Button size="sm" variant="outline" data-testid="memory-graph-refresh" onClick={reload}>
          {t("panel.memory.refresh")}
        </Button>
      </div>

      {status === "loading" ? (
        <LoadingState label={t("panel.memory.loading")} testId="memory-graph-loading" />
      ) : status === "error" ? (
        degrade !== null ? null : (
          <ErrorState
            title={t("panel.memory.loadFailed")}
            code={loadError?.code ?? ""}
            message={loadError?.message ?? ""}
            testId="memory-graph-error"
            actions={
              <Button size="sm" variant="outline" onClick={reload}>
                {t("panel.memory.retry")}
              </Button>
            }
          />
        )
      ) : (
        <div className={css.card} data-testid="memory-graph-card">
          {graph.nodes.length === 0 ? (
            <div className={css.emptyBox} data-testid="memory-graph-empty">
              <strong>{t("panel.memory.graph.empty.title")}</strong>
              <span>{t("panel.memory.graph.empty.desc")}</span>
            </div>
          ) : (
            <div className={css.graphWrap}>
              <div className={css.sectionHeader}>
                <span className={css.count} data-testid="memory-graph-counts">
                  {t("panel.memory.graph.nodes", { n: graph.nodes.length })} ·{" "}
                  {t("panel.memory.graph.edges", { n: layout.links.length })}
                </span>
                <span className={css.count} data-testid="memory-graph-max">
                  {t("panel.memory.graph.maxNodes", { n: maxNodes })}
                </span>
              </div>
              <svg
                className={css.graphSvg}
                data-testid="memory-graph"
                role="img"
                aria-label={t("panel.memory.graph.aria", {
                  nodes: graph.nodes.length,
                  edges: layout.links.length,
                })}
                viewBox={`0 0 ${logic.GRAPH_WIDTH} ${logic.GRAPH_HEIGHT}`}
                preserveAspectRatio="xMidYMid meet"
              >
                <g data-testid="memory-graph-edges">
                  {layout.links.map((link, index) => (
                    <g
                      key={`${link.edge.from}-${link.edge.to}-${index}`}
                      data-testid={`memory-graph-edge-${index}`}
                    >
                      <title>
                        {t("panel.memory.graph.relationTitle", {
                          from: link.from.node.label,
                          to: link.to.node.label,
                          relation: link.edge.relation,
                        })}
                      </title>
                      <line
                        className={css.graphEdge}
                        x1={link.from.x}
                        y1={link.from.y}
                        x2={link.to.x}
                        y2={link.to.y}
                      />
                      <text
                        className={css.graphEdgeLabel}
                        x={(link.from.x + link.to.x) / 2}
                        y={(link.from.y + link.to.y) / 2 - 4}
                        textAnchor="middle"
                      >
                        {link.edge.relation}
                      </text>
                    </g>
                  ))}
                </g>
                <g data-testid="memory-graph-nodes">
                  {layout.positions.map((pos, index) => (
                    <g
                      key={pos.node.id}
                      data-testid={`memory-graph-node-${index}`}
                      data-kind={pos.node.kind}
                      data-label={pos.node.label}
                    >
                      <title>{pos.node.label}</title>
                      <circle
                        className={css.graphCircle}
                        data-kind={pos.node.kind}
                        cx={pos.x}
                        cy={pos.y}
                        r={logic.nodeRadius(pos.node.weight)}
                      />
                      <text className={css.graphLabel} x={pos.x} y={pos.y + 4} textAnchor="middle">
                        {pos.node.label}
                      </text>
                    </g>
                  ))}
                </g>
              </svg>
              <div className={css.graphLegend} data-testid="memory-graph-legend">
                <span className={css.legendItem}>
                  <span className={css.legendDot} data-kind="person" />
                  {t("panel.memory.graph.kind.person")}
                </span>
                <span className={css.legendItem}>
                  <span className={css.legendDot} data-kind="place" />
                  {t("panel.memory.graph.kind.place")}
                </span>
                <span className={css.legendItem}>
                  <span className={css.legendLine} />
                  {t("panel.memory.graph.kind.edge")}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

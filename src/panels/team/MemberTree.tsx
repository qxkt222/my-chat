// panels/team/MemberTree.tsx — 成员树：根（Lead）+ spawn/fork 后代（subagents.listDescendants 投影）。
// 实时状态来自 getTaskboard.members[].activity（running = 该子代理会话仍挂载）与根会话的 session/state。
import type { CSSProperties, ReactNode } from "react";
import { Button, StateDot, Tag, type StateDotState, type TagTone } from "@/ui/primitives";
import type { TeamT } from "./i18n";
import type { MemberTreeNode } from "./types";
import css from "./team.module.css";

export interface MemberTreeProps {
  t: TeamT;
  nodes: MemberTreeNode[];
  selectedId: string | null;
  onSelect: (memberId: string) => void;
}

function activityTone(activity: MemberTreeNode["activity"]): TagTone {
  if (activity === "running") return "info";
  if (activity === "inactive") return "neutral";
  return "warning";
}

function activityKey(activity: MemberTreeNode["activity"]): string {
  return activity === "running"
    ? "panel.team.runtime.activity.running"
    : activity === "inactive"
      ? "panel.team.runtime.activity.inactive"
      : "panel.team.task.status.unknown";
}

function dotState(node: MemberTreeNode): StateDotState {
  if (node.kind === "diagnostic") return "error";
  if (node.activity === "running") return "ongoing";
  if (node.activity === "inactive") return "idle";
  return "warning";
}

function modeKey(mode: string | null): string | null {
  if (mode === "one-shot") return "panel.team.runtime.mode.oneShot";
  if (mode === "continuable") return "panel.team.runtime.mode.continuable";
  if (mode === "external") return "panel.team.runtime.mode.external";
  if (mode === "unknown") return "panel.team.runtime.mode.unknown";
  return null;
}

export function MemberTree({ t, nodes, selectedId, onSelect }: MemberTreeProps): ReactNode {
  const children = nodes.filter((n) => n.kind !== "root");
  return (
    <section className={css.card} data-testid="team-member-tree-card">
      <div className={css.toolbar}>
        <h4 className={css.sectionTitle}>{t("panel.team.runtime.memberTree")}</h4>
        <span className={css.count} data-testid="team-member-count">
          {t("panel.team.runtime.membersCount", { n: children.length })}
        </span>
      </div>
      {nodes.length === 0 ? (
        <div className={css.empty} data-testid="team-member-tree-empty">
          <strong>{t("panel.team.runtime.memberTreeEmpty")}</strong>
          <span className={css.hint}>{t("panel.team.runtime.memberTreeEmptyHint")}</span>
        </div>
      ) : (
        <ul className={css.tree} data-testid="team-member-tree">
          {nodes.map((node) => {
            const selected = node.id === selectedId;
            const style = { "--depth": node.depth } as CSSProperties;
            const mKey = modeKey(node.mode);
            return (
              <li
                key={node.key}
                className={css.treeNode}
                style={style}
                data-testid={`team-member-node-${node.id}`}
                data-depth={node.depth}
                data-kind={node.kind}
                data-activity={node.activity}
                data-selected={selected ? "true" : "false"}
              >
                <StateDot state={dotState(node)} />
                <div className={css.treeMain}>
                  <div className={css.rowTitleLine}>
                    <span className={css.rowTitle}>{node.name}</span>
                    {node.kind === "root" ? (
                      <Tag tone="solid">{t("panel.team.runtime.rootBadge")}</Tag>
                    ) : node.kind === "diagnostic" ? (
                      <Tag tone="danger">
                        {t("panel.team.runtime.diagnostic", { reason: node.reason ?? "?" })}
                      </Tag>
                    ) : (
                      <Tag tone={activityTone(node.activity)}>{t(activityKey(node.activity))}</Tag>
                    )}
                    {mKey !== null && <Tag tone="outline">{t(mKey)}</Tag>}
                    {node.depth > 0 && (
                      <span className={css.rowSub}>
                        {t("panel.team.runtime.depth", { depth: node.depth })}
                      </span>
                    )}
                    {node.path !== null && node.path !== "" && (
                      <span className={css.rowSub}>{node.path}</span>
                    )}
                  </div>
                  <span className={css.rowSub}>
                    {node.id}
                    {node.kind === "root"
                      ? ""
                      : node.parentId !== null
                        ? ` ← ${node.parentId}`
                        : ""}
                  </span>
                </div>
                {node.kind !== "diagnostic" && (
                  <div className={css.rowActions}>
                    <Button
                      variant={selected ? "primary" : "outline"}
                      size="sm"
                      aria-pressed={selected}
                      data-testid={`team-member-select-${node.id}`}
                      onClick={() => onSelect(node.id)}
                    >
                      {t("panel.team.runtime.selectMember")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

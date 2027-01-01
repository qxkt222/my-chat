// panels/simulate/SimulationView.tsx — 推演面板视图（W8-C）：内核降级占位 / 加载 / 错误重试 / 侧栏 + 主区。
// 主区 = 顶栏（类型、时间、旁观、待处理标记、配置/面板开关）+ StatePanels + MessageList + 推演控制条 + 输入区；
// 弹层 = NewSimulationModal / ConfigPanel / 删除确认。

import { useState, type ReactNode } from "react";
import {
  Anchor,
  Clock,
  Dices,
  PanelLeftOpen,
  RefreshCw,
  ScrollText,
  Send,
  Settings2,
  BookOpen,
  Square,
  X,
} from "lucide-react";
import { Button, Modal } from "@/ui/primitives";
import { ConfigPanel } from "./ConfigPanel";
import { MessageList } from "./MessageList";
import { NewSimulationModal } from "./NewSimulationModal";
import { Sidebar } from "./Sidebar";
import { StatePanels } from "./StatePanels";
import { SimErrorBar } from "./SimErrorBar";
import { DICE_OPTIONS } from "./logic";
import type { SimConversation } from "./types";
import { useSimulate, type SimController } from "./useSimulate";
import type { PanelProps } from "../types";
import css from "./simulate.module.css";

function DeleteConfirm({ c, conv }: { c: SimController; conv: SimConversation }): ReactNode {
  const { t } = c;
  return (
    <Modal
      open
      onClose={c.cancelDelete}
      title={t("panel.simulate.delete.title")}
      tone="warning"
      closeLabel={t("panel.simulate.action.close")}
      footer={
        <div className={css.modalFooter}>
          <Button
            variant="outline"
            size="sm"
            data-testid="sim-delete-cancel"
            onClick={c.cancelDelete}
          >
            {t("panel.simulate.action.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="sim-delete-confirm"
            onClick={() => {
              void c.confirmDelete();
            }}
          >
            {t("panel.simulate.delete.confirm")}
          </Button>
        </div>
      }
    >
      <p className={css.confirmBody} data-testid="sim-delete-body">
        {t("panel.simulate.delete.body", { title: conv.title })}
      </p>
    </Modal>
  );
}

function ActiveConversation({ c, conv }: { c: SimController; conv: SimConversation }): ReactNode {
  const { t } = c;
  const [timeDur, setTimeDur] = useState("");
  const [diceSel, setDiceSel] = useState<string>("D100");
  const [diceTh, setDiceTh] = useState("");

  const locked = c.readOnly || conv.archived;
  const rounds =
    c.roundsDraft !== null && c.roundsDraft.id === conv.sessionId
      ? c.roundsDraft.n
      : conv.autoRounds;

  const submit = (): void => {
    const text = c.input.trim();
    if (text === "" || c.running || locked) return;
    c.setInput("");
    void c.sendRound(text);
  };

  return (
    <>
      <div className={css.topbar} data-testid="sim-topbar">
        <span className={css.typeBadge} data-type={conv.type} data-testid="sim-type-badge">
          {t(`panel.simulate.type.${conv.type}`)}
        </span>
        {conv.timeLabel !== "" && (
          <span
            className={css.timeLabel}
            data-testid="sim-time-label"
            title={t("panel.simulate.time.label")}
          >
            <Clock className={css.iconSm} aria-hidden="true" />
            {conv.timeLabel}
          </span>
        )}
        {conv.archived && (
          <span className={css.warnChip} data-testid="sim-archived-tag">
            {t("panel.simulate.archivedTag")}
          </span>
        )}
        <div className={css.spacer} />
        {conv.anchorDue && (
          <span
            className={css.dueBadge}
            data-testid="sim-due-anchor"
            title={t("panel.simulate.due.editHint")}
          >
            <Anchor className={css.iconSm} aria-hidden="true" />
            {t("panel.simulate.due.anchor")}
          </span>
        )}
        {conv.summaryDue && (
          <span
            className={css.dueBadge}
            data-testid="sim-due-summary"
            title={t("panel.simulate.due.editHint")}
          >
            {t("panel.simulate.due.summary")}
          </span>
        )}
        <label className={css.inlineCheck} title={t("panel.simulate.topbar.observerHint")}>
          <input
            type="checkbox"
            data-testid="sim-observer"
            checked={conv.observerMode}
            disabled={locked}
            onChange={(e) => {
              c.setObserverMode(e.target.checked);
            }}
          />
          <span>{t("panel.simulate.topbar.observer")}</span>
        </label>
        <button
          type="button"
          className={css.iconButton}
          data-testid="sim-toggle-state"
          aria-pressed={c.showState}
          title={t("panel.simulate.topbar.toggleState")}
          aria-label={t("panel.simulate.topbar.toggleState")}
          onClick={c.toggleStatePanel}
        >
          <BookOpen className={css.iconSm} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={css.iconButton}
          data-testid="sim-toggle-timeline"
          aria-pressed={c.showTimeline}
          title={t("panel.simulate.topbar.toggleTimeline")}
          aria-label={t("panel.simulate.topbar.toggleTimeline")}
          onClick={c.toggleTimelinePanel}
        >
          <ScrollText className={css.iconSm} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={css.iconButton}
          data-testid="sim-config-button"
          title={t("panel.simulate.topbar.config")}
          aria-label={t("panel.simulate.topbar.config")}
          onClick={c.openConfig}
        >
          <Settings2 className={css.iconSm} aria-hidden="true" />
        </button>
      </div>

      {conv.archived && (
        <div className={css.warnBanner} data-testid="sim-archived-banner" role="status">
          {t("panel.simulate.banner.archived")}
        </div>
      )}

      {(c.showState || c.showTimeline) && <StatePanels key={conv.sessionId} c={c} conv={conv} />}

      <MessageList c={c} />

      <div className={css.controls} data-testid="sim-controls">
        <div className={css.controlGroup}>
          <button
            type="button"
            className={css.button}
            data-testid="sim-continue"
            title={t("panel.simulate.continueHint")}
            disabled={c.running || locked}
            onClick={() => {
              void c.continueRounds(rounds);
            }}
          >
            <RefreshCw className={css.iconSm} aria-hidden="true" />
            {t("panel.simulate.continue")}
          </button>
          <input
            type="number"
            min={1}
            max={10}
            className={css.inputNumberSm}
            data-testid="sim-rounds"
            aria-label={t("panel.simulate.rounds.label")}
            value={rounds}
            onChange={(e) => {
              c.setRounds(Number(e.target.value) || 1);
            }}
          />
          <span className={css.controlLabel}>{t("panel.simulate.rounds.suffix")}</span>
        </div>

        <div className={css.controlGroup}>
          <input
            className={css.inputSm}
            data-testid="sim-time-duration"
            value={timeDur}
            disabled={locked}
            placeholder={t("panel.simulate.timeStep.placeholder")}
            aria-label={t("panel.simulate.timeStep.placeholder")}
            onChange={(e) => {
              setTimeDur(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (timeDur.trim() !== "" && !c.running && !locked) {
                  const d = timeDur;
                  setTimeDur("");
                  void c.timeStep(d);
                }
              }
            }}
          />
          <button
            type="button"
            className={css.button}
            data-testid="sim-time-go"
            disabled={c.running || locked || timeDur.trim() === ""}
            onClick={() => {
              const d = timeDur;
              setTimeDur("");
              void c.timeStep(d);
            }}
          >
            <Clock className={css.iconSm} aria-hidden="true" />
            {t("panel.simulate.timeStep.go")}
          </button>
        </div>

        {conv.type === "tactical" && (
          <div className={css.controlGroup}>
            <select
              className={css.selectSm}
              data-testid="sim-dice-select"
              aria-label={t("panel.simulate.dice.label")}
              value={diceSel}
              disabled={locked}
              onChange={(e) => {
                setDiceSel(e.target.value);
              }}
            >
              {DICE_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <input
              className={css.inputThreshold}
              data-testid="sim-dice-threshold"
              value={diceTh}
              disabled={locked}
              placeholder={t("panel.simulate.dice.threshold")}
              aria-label={t("panel.simulate.dice.threshold")}
              onChange={(e) => {
                setDiceTh(e.target.value);
              }}
            />
            <button
              type="button"
              className={css.button}
              data-testid="sim-dice-roll"
              title={t("panel.simulate.dice.hint")}
              disabled={locked}
              onClick={() => {
                c.appendDiceRoll(diceSel, diceTh);
              }}
            >
              <Dices className={css.iconSm} aria-hidden="true" />
              {t("panel.simulate.dice.roll")}
            </button>
          </div>
        )}
      </div>

      <div className={css.composer}>
        <textarea
          className={css.composerInput}
          data-testid="sim-input"
          rows={2}
          value={c.input}
          disabled={locked}
          placeholder={t("panel.simulate.input.placeholder")}
          aria-label={t("panel.simulate.input.placeholder")}
          onChange={(e) => {
            c.setInput(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {c.running ? (
          <button
            type="button"
            className={css.stopButton}
            data-testid="sim-stop"
            title={t("panel.simulate.input.stop")}
            onClick={() => {
              void c.cancelRound();
            }}
          >
            <Square className={css.iconSm} aria-hidden="true" />
            {t("panel.simulate.input.stop")}
          </button>
        ) : (
          <button
            type="button"
            className={css.sendButton}
            data-testid="sim-send"
            title={t("panel.simulate.input.send")}
            disabled={locked || c.input.trim() === ""}
            onClick={submit}
          >
            <Send className={css.iconSm} aria-hidden="true" />
            {t("panel.simulate.input.send")}
          </button>
        )}
      </div>
    </>
  );
}

export function SimulationView(props: PanelProps): ReactNode {
  const c = useSimulate(props);
  const { t } = c;
  const active = c.active;

  return (
    <section
      className={css.root}
      data-panel="simulate"
      data-panel-id="simulate"
      data-testid="panel-simulate"
      data-kernel-state={c.kernelState}
    >
      <header className={css.header}>
        <div className={css.headerTitles}>
          <h1 className={css.title}>{t("panel.simulate.title")}</h1>
          <span className={css.subtitle}>{t("panel.simulate.subtitle")}</span>
        </div>
        {c.kernelState === "degraded" && (
          <span className={css.warnChip} data-testid="sim-kernel-degraded" role="status">
            {t("panel.simulate.kernel.degraded")}
          </span>
        )}
      </header>

      {!c.kernelUsable ? (
        <div className={css.stateBox} data-testid="sim-degraded" role="status">
          <h2 className={css.stateTitle}>
            {c.kernelState === "down"
              ? t("panel.simulate.kernel.down")
              : t("panel.simulate.kernel.connecting")}
          </h2>
          <p className={css.hint}>{t("panel.simulate.kernel.retryHint")}</p>
          <button
            type="button"
            className={css.button}
            data-testid="sim-degraded-retry"
            onClick={c.retryBoot}
          >
            {t("panel.simulate.kernel.retry")}
          </button>
        </div>
      ) : c.boot.state === "loading" ? (
        <div className={css.stateBox} data-testid="sim-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panel.simulate.loading")}</p>
        </div>
      ) : c.boot.state === "error" ? (
        <div className={css.stateBox} data-testid="sim-boot-error" role="alert">
          <h2 className={css.stateTitle}>{t("panel.simulate.error.bootFailed")}</h2>
          <SimErrorBar
            t={t}
            err={c.boot.error}
            testId="sim-boot-error-bar"
            onModels={c.goModels}
            onRetry={c.retryBoot}
          />
        </div>
      ) : (
        <div className={css.body}>
          {c.sidebarOpen ? (
            <Sidebar c={c} />
          ) : (
            <aside className={css.sidebarCollapsed}>
              <button
                type="button"
                className={css.iconButton}
                data-testid="sim-sidebar-expand"
                title={t("panel.simulate.sidebar.expand")}
                aria-label={t("panel.simulate.sidebar.expand")}
                onClick={c.toggleSidebar}
              >
                <PanelLeftOpen className={css.icon} aria-hidden="true" />
              </button>
            </aside>
          )}

          <main className={css.main}>
            {c.readOnly && (
              <div className={css.readOnlyBanner} data-testid="sim-readonly-banner" role="status">
                {t("panel.simulate.banner.readOnly")}
              </div>
            )}
            {c.notice !== null && (
              <div
                className={css.notice}
                data-kind={c.notice.kind}
                data-testid="sim-notice"
                role="status"
              >
                <span>{t(c.notice.key, c.notice.vars)}</span>
                <button
                  type="button"
                  className={css.iconButton}
                  data-testid="sim-notice-dismiss"
                  aria-label={t("panel.simulate.action.close")}
                  onClick={c.clearNotice}
                >
                  <X className={css.iconSm} aria-hidden="true" />
                </button>
              </div>
            )}

            {c.missingConvId !== null ? (
              <div className={css.stateBox} data-testid="sim-not-found" role="status">
                <h2 className={css.stateTitle}>{t("panel.simulate.notFound.title")}</h2>
                <p className={css.hint}>
                  {t("panel.simulate.notFound.hint", { id: c.missingConvId })}
                </p>
                <div className={css.rowGap}>
                  {c.conversations.length > 0 && (
                    <button
                      type="button"
                      className={css.button}
                      data-testid="sim-not-found-first"
                      onClick={c.openFirst}
                    >
                      {t("panel.simulate.notFound.back")}
                    </button>
                  )}
                  <button
                    type="button"
                    className={css.buttonPrimary}
                    data-testid="sim-not-found-new"
                    onClick={c.openNewModal}
                  >
                    {t("panel.simulate.welcome.new")}
                  </button>
                </div>
              </div>
            ) : active === null ? (
              c.readOnly ? null : (
                <div className={css.stateBox} data-testid="sim-welcome">
                  <h2 className={css.stateTitle}>{t("panel.simulate.welcome.title")}</h2>
                  <p className={css.hint}>{t("panel.simulate.welcome.hint")}</p>
                  <button
                    type="button"
                    className={css.buttonPrimary}
                    data-testid="sim-welcome-new"
                    onClick={c.openNewModal}
                  >
                    {t("panel.simulate.welcome.new")}
                  </button>
                </div>
              )
            ) : (
              <ActiveConversation key={active.sessionId} c={c} conv={active} />
            )}
          </main>

          {c.newModalOpen && <NewSimulationModal c={c} />}
          {c.configOpen && active !== null && <ConfigPanel c={c} conv={active} />}
          {c.deleteTarget !== null && <DeleteConfirm c={c} conv={c.deleteTarget} />}
        </div>
      )}
    </section>
  );
}

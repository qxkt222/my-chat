// panels/ModelsPanel.tsx — 模型与服务商面板。
//
// 旧设置弹窗的 `models` + `adapter` 两个 tab 合并到这里（任务书映射表）：
//   模型   —— 默认模型、per-model 参数草稿、连接档案（沿用 ModelsTab）；
//   服务商 —— 已配置连接列表，删除需确认；
//   适配器 —— AdapterConfigDialog 内嵌模式。
//
// 草稿语义：per-model 参数只改本地副本，「保存」才写 store + 落库；
// 「取消」丢弃草稿并回到 store 值，保证取消后的下一次 save() 不会带上已取消的值。

import { useState } from "react";
import { Server, Trash2 } from "lucide-react";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { ListRow } from "@/components/ui/ListRow";
import { IconButton } from "@/components/ui/IconButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { AdapterConfigDialog } from "@/components/adapters/AdapterConfigDialog";
import { ModelWizard } from "@/components/settings/ModelWizard";
import { ModelsTab } from "@/components/settings/settings-dialog/ModelsTab";
import type { ModelConfig, ModelParameters } from "@/types";

type ModelsPanelTab = "models" | "providers" | "adapters";

/**
 * 外层按 scope 重挂：对话 ↔ 工作 切换时草稿必须按新 scope 重新取值，
 * 而无关 store 更新（模型列表刷新等）不能覆盖正在编辑的草稿。
 */
export function ModelsPanel() {
  const scope = useSettingsStore((state) => state.scope);
  return <ModelsPanelContent key={scope} />;
}

function ModelsPanelContent() {
  const t = useT();
  const s = useSettingsStore();

  const [models, setModels] = useState<ModelConfig[]>(() => [
    ...useSettingsStore.getState().models,
  ]);
  const [active, setActive] = useState(() => useSettingsStore.getState().activeModel);
  const [profileName, setProfileName] = useState("");
  const [showWizard, setShowWizard] = useState(false);
  const [tab, setTab] = useState<ModelsPanelTab>("models");

  /** F2 per-model 参数行内编辑：只改本地草稿，保存才提交到 store/落盘。 */
  const patchModelParams = (
    i: number,
    params: { temperature?: number | undefined; max_tokens?: number | undefined }
  ) => {
    const merged: ModelParameters = { ...(models[i]?.parameters || {}) };
    for (const [k, v] of Object.entries(params)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        merged[k as keyof ModelParameters] = v;
      } else {
        delete merged[k as keyof ModelParameters];
      }
    }
    setModels(models.map((m, j) => (j === i ? { ...m, parameters: merged } : m)));
  };

  /** 把 per-model 草稿提交到 store（保存时调用；取消则直接丢弃）。 */
  const commitModelParams = () => {
    const st = useSettingsStore.getState();
    for (const m of models) {
      if (m.parameters === undefined) continue;
      st.updateModel(m.name, { parameters: m.parameters });
    }
  };

  const save = async (): Promise<void> => {
    try {
      commitModelParams();
      await useSettingsStore.getState().save();
    } catch (e) {
      showToast("error", `${t("settings.saveFailed")} ${String(e)}`);
      return;
    }
    setModels([...useSettingsStore.getState().models]);
    showToast("success", t("settings.savedToast"));
  };

  const reset = () => {
    const st = useSettingsStore.getState();
    setModels([...st.models]);
    setActive(st.activeModel);
    setProfileName("");
  };

  const removeProvider = async (name: string): Promise<void> => {
    // 删除不可恢复（API Key 只存在这条配置里），所以先确认再落库。
    const ok = await askConfirm(t("models.removeConfirm", { name }));
    if (!ok) return;
    try {
      await useSettingsStore.getState().removeModel(name);
    } catch (e) {
      showToast("error", `${t("models.removeFailed")} ${String(e)}`);
      return;
    }
    setModels([...useSettingsStore.getState().models]);
    setActive(useSettingsStore.getState().activeModel);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="models">
      <Panel
        title={t("nav.models")}
        subtitle={t("settings.panel.models")}
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={reset}>
              {t("settings.cancel")}
            </Button>
            <Button size="sm" onClick={() => void save()}>
              {t("settings.save")}
            </Button>
          </>
        }
      >
        <div className="mb-sp-4">
          <Tabs
            ariaLabel={t("settings.panel.models")}
            value={tab}
            onChange={(value) =>
              setTab(value === "providers" || value === "adapters" ? value : "models")
            }
            items={[
              { value: "models", label: t("settings.models") },
              { value: "providers", label: t("settings.panel.providers") },
              { value: "adapters", label: t("settings.panel.adapters") },
            ]}
          />
        </div>

        {tab === "models" && (
          <ModelsTab
            models={models}
            setModels={setModels}
            active={active}
            setActive={setActive}
            profileName={profileName}
            setProfileName={setProfileName}
            showWizard={showWizard}
            setShowWizard={setShowWizard}
            patchModelParams={patchModelParams}
            s={s}
          />
        )}

        {tab === "providers" && (
          <Card bodyClassName="p-0">
            {models.length === 0 ? (
              <EmptyState
                icon={<Server className="h-5 w-5" />}
                title={t("settings.panel.noProviders")}
                action={
                  <Button size="sm" onClick={() => setShowWizard(true)}>
                    {t("settings.addModel")}
                  </Button>
                }
              />
            ) : (
              <div className="divide-y divide-[var(--line)]">
                {models.map((m) => (
                  <ListRow
                    key={m.name}
                    leading={<Server className="h-4 w-4 text-ink-mute" />}
                    title={
                      <span className="flex items-center gap-sp-2">
                        {m.name}
                        {m.name === active && (
                          <Badge tone="blue">{t("settings.defaultModel")}</Badge>
                        )}
                      </span>
                    }
                    meta={`${m.provider || "custom"} · ${m.api_url}`}
                    actions={
                      <IconButton
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        label={`${t("data.delete")} ${m.name}`}
                        onClick={() => void removeProvider(m.name)}
                      />
                    }
                  />
                ))}
              </div>
            )}
          </Card>
        )}

        {tab === "adapters" && (
          <Card title={t("adapter.title")}>
            <AdapterConfigDialog open embedded onClose={() => setTab("models")} />
          </Card>
        )}
      </Panel>

      {showWizard && (
        <ModelWizard
          onDone={() => {
            setShowWizard(false);
            setModels([...useSettingsStore.getState().models]);
            setActive(useSettingsStore.getState().activeModel);
          }}
        />
      )}
    </div>
  );
}

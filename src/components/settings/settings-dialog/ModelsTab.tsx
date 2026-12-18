import { Plus, Trash2 } from "lucide-react";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import type { ModelConfig } from "@/types";
import { ModelWizard } from "../ModelWizard";

type SettingsStore = ReturnType<typeof useSettingsStore.getState>;

export interface ModelsTabProps {
  models: ModelConfig[];
  setModels: (models: ModelConfig[]) => void;
  active: string;
  setActive: (name: string) => void;
  profileName: string;
  setProfileName: (name: string) => void;
  showWizard: boolean;
  setShowWizard: (open: boolean) => void;
  patchModelParams: (
    i: number,
    params: { temperature?: number | undefined; max_tokens?: number | undefined }
  ) => void;
  s: SettingsStore;
}

/** 设置弹窗「模型」tab：默认模型选择 + per-model 参数草稿 + 连接配置档案 + 新建向导。 */
export function ModelsTab({
  models,
  setModels,
  active,
  setActive,
  profileName,
  setProfileName,
  showWizard,
  setShowWizard,
  patchModelParams,
  s,
}: ModelsTabProps) {
  const t = useT();

  /**
   * 删除模型/服务商：一律先确认。API Key 只存在这条配置里，删掉不可恢复，
   * 所以文案必须把后果写清楚；落库失败要提示，成功后再从 store 刷新列表。
   */
  const removeProvider = async (name: string): Promise<void> => {
    const ok = await askConfirm(t("models.removeConfirm", { name }));
    if (!ok) return;
    try {
      await s.removeModel(name);
    } catch (e) {
      showToast("error", `${t("models.removeFailed")} ${String(e)}`);
      return;
    }
    setModels([...useSettingsStore.getState().models]);
    setActive(useSettingsStore.getState().activeModel);
  };

  return (
    <>
      {models.length > 0 && (
        <div className="flex items-center gap-2 mb-4 p-3 bg-primary/5 border border-primary/20 rounded-md">
          <label className="text-xs font-medium whitespace-nowrap">
            {t("settings.defaultModel")}:
          </label>
          <select
            value={active}
            onChange={(e) => {
              setActive(e.target.value);
              s.setActiveModel(e.target.value);
              s.persistActiveModel(e.target.value);
            }}
            className="flex-1 px-2 py-1.5 text-xs bg-background border border-input rounded"
          >
            <option value="">-- {t("no.model")} --</option>
            {models.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {models.map((m, i) => (
        <div key={i} className="p-3 border border-border rounded-md bg-card mb-2">
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <div className="text-xs font-medium">{m.name}</div>
              <div className="text-[10px] text-muted-foreground truncate">
                {m.api_url} / {m.model || m.name}
              </div>
            </div>
            <button
              onClick={() => void removeProvider(m.name)}
              aria-label={`${t("data.delete")} ${m.name}`}
              className="p-1 rounded hover:bg-destructive/20 text-muted-foreground hover:text-destructive shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          {/* F2 per-model 参数（随「保存」按钮一起落盘到 params_json） */}
          <div className="flex items-center gap-3 mt-2 pl-1 text-[10px] text-muted-foreground">
            <label className="flex items-center gap-1">
              {t("settings.tempLabel")}
              <input
                type="number"
                min="0"
                max="2"
                step="0.1"
                value={m.parameters?.temperature ?? ""}
                placeholder={(s.defaultParameters.temperature ?? 0.7).toFixed(1)}
                onChange={(e) =>
                  patchModelParams(i, {
                    temperature: e.target.value === "" ? undefined : +e.target.value,
                  })
                }
                className="w-16 px-1.5 py-0.5 bg-background border border-input rounded"
              />
            </label>
            <label className="flex items-center gap-1">
              {t("settings.maxTokens")}
              <input
                type="number"
                min="1"
                step="1"
                value={m.parameters?.max_tokens ?? ""}
                placeholder={String(s.defaultParameters.max_tokens ?? 2048)}
                onChange={(e) =>
                  patchModelParams(i, {
                    max_tokens: e.target.value === "" ? undefined : +e.target.value,
                  })
                }
                className="w-20 px-1.5 py-0.5 bg-background border border-input rounded"
              />
            </label>
            <span className="ml-auto opacity-70">{t("settings.perModelHint")}</span>
          </div>
        </div>
      ))}
      <p className="text-[10px] text-muted-foreground mb-2">{t("settings.multiKeyHint")}</p>
      {/* 连接配置档案(酒馆 Connection Profiles):多套 API 连接一键切换 */}
      <div className="p-3 border border-border rounded-md bg-card mb-2">
        <div className="text-xs font-medium mb-1 flex items-center gap-1.5">
          <span className="text-primary">▦</span> {t("settings.profiles")}
          <span className="text-[9px] text-muted-foreground">{t("settings.profileHint")}</span>
        </div>
        {s.connectionProfiles.length > 0 && (
          <div className="space-y-1 mb-2">
            {s.connectionProfiles.map((p) => (
              <div key={p.id} className="flex items-center gap-2 text-[11px]">
                <span className="flex-1 min-w-0 truncate">
                  <span className="font-medium">{p.name}</span>
                  <span className="text-muted-foreground"> · {p.model}</span>
                </span>
                <button
                  onClick={() => {
                    void s.applyConnectionProfile(p.id).then((ok) => {
                      showToast(
                        ok ? "success" : "error",
                        ok ? t("settings.profileApplied") : t("settings.profileNeedModel")
                      );
                      setModels([...useSettingsStore.getState().models]);
                    });
                  }}
                  className="px-2 py-0.5 rounded border border-input hover:bg-muted"
                >
                  {t("settings.profileApply")}
                </button>
                <button
                  onClick={() => void s.removeConnectionProfile(p.id)}
                  className="p-0.5 rounded hover:bg-destructive/20 text-destructive"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <input
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
            placeholder={t("settings.profileName")}
            className="flex-1 px-2 py-1 text-[11px] bg-background border border-input rounded"
          />
          <button
            onClick={() => {
              if (!profileName.trim()) {
                showToast("error", t("settings.profileNeedName"));
                return;
              }
              const m = models.find((x) => x.name === active);
              if (!m) {
                showToast("error", t("settings.profileNeedModel"));
                return;
              }
              void s.saveConnectionProfile({
                id: crypto.randomUUID(),
                name: profileName.trim(),
                api_url: m.api_url,
                api_key: m.api_key,
                model: m.model,
                created_at: new Date().toISOString(),
              });
              setProfileName("");
              showToast("success", t("settings.profileSaved"));
            }}
            className="px-2 py-1 text-[11px] rounded bg-primary text-primary-foreground hover:bg-primary/90 shrink-0"
          >
            {t("settings.profileSave")}
          </button>
        </div>
      </div>
      <button
        onClick={() => setShowWizard(true)}
        className="w-full py-3 border-2 border-dashed border-border rounded-lg text-xs text-muted-foreground hover:text-primary hover:border-primary/50 transition-colors flex items-center justify-center gap-1"
      >
        <Plus className="w-3.5 h-3.5" /> {t("settings.addModel")}
      </button>

      {showWizard && (
        <ModelWizard
          onDone={() => {
            setShowWizard(false);
            setModels([...useSettingsStore.getState().models]);
            setActive(useSettingsStore.getState().activeModel);
          }}
        />
      )}
    </>
  );
}

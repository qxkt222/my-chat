import { useEffect } from "react";
import { pickFile, probeDrawService } from "@/lib/tauri";
import { useSettingsStore, type DrawEngineSetting } from "@/stores/useSettingsStore";
import { useSdStore } from "@/stores/useSdStore";
import { useT } from "@/lib/i18n";
import type { DrawEngine } from "@/types";

type SettingsStore = ReturnType<typeof useSettingsStore.getState>;

export interface DrawingTabProps {
  s: SettingsStore;
  /** 绘图「测试连接」状态：ok/offline 显示服务信息，error 显示可读错误。
   *  状态由父组件持有 —— 切换 tab 时面板会卸载，但测试结果必须保留。 */
  drawProbe: { kind: "ok" | "offline" | "error"; text: string } | null;
  setDrawProbe: (value: { kind: "ok" | "offline" | "error"; text: string } | null) => void;
  drawTesting: boolean;
  setDrawTesting: (value: boolean) => void;
}

/** 设置弹窗「绘图」tab：引擎/地址/密钥 + 连接测试 + 默认参数 + 搭建指引。 */
export function DrawingTab({
  s,
  drawProbe,
  setDrawProbe,
  drawTesting,
  setDrawTesting,
}: DrawingTabProps) {
  const t = useT();
  const sd = useSdStore();

  // 只加载一次：配置 + 内置二进制探测
  useEffect(() => {
    const st = useSdStore.getState();
    void st.load();
    void st.detectBundled();
  }, []);

  const chooseSdModel = async () => {
    const path = await pickFile("SD 模型", ["safetensors", "ckpt", "gguf"]);
    if (path) await sd.setModelPath(path);
  };

  /**
   * 测试绘图服务连接。`chat-model` 旧行为没有独立服务地址，沿用当前聊天模型的
   * api_url/api_key（Rust 侧会归一化并补 /images/generations）。
   */
  const runDrawProbe = async () => {
    if (drawTesting) return;
    const st = useSettingsStore.getState();
    const dc = st.drawConfig;
    let engine: DrawEngine = "openai";
    let baseUrl = dc.baseUrl.trim();
    let apiKey = dc.apiKey;
    if (dc.engine === "chat-model") {
      const model = st.models.find((m) => m.name === st.activeModel);
      baseUrl = model?.api_url || "";
      apiKey = model?.api_key || "";
    } else {
      engine = dc.engine;
    }
    if (!baseUrl) {
      setDrawProbe({ kind: "error", text: t("draw.needBaseUrl") });
      return;
    }
    setDrawTesting(true);
    setDrawProbe(null);
    try {
      const info = await probeDrawService(engine, baseUrl, apiKey);
      const parts: string[] = [];
      if (!info.online) {
        // online=false 表示连不上；此时不能再追加「未返回模型列表」，否则双重误导
        parts.push(t("draw.testOffline"));
      } else if (info.models.length === 0) {
        parts.push(t("draw.testOnlineNoModels"));
      } else {
        parts.push(t("draw.testOnline"));
        parts.push(`${t("draw.modelsLabel")}: ${info.models.join(", ")}`);
      }
      if (info.samplers.length > 0) {
        parts.push(`${t("draw.samplersLabel")}: ${info.samplers.join(", ")}`);
      }
      setDrawProbe({ kind: info.online ? "ok" : "offline", text: parts.join(" · ") });
    } catch (e) {
      setDrawProbe({ kind: "error", text: `${t("draw.testFailed")}${String(e)}` });
    } finally {
      setDrawTesting(false);
    }
  };

  const patchDrawDefaults = (patch: Partial<typeof s.drawConfig.defaults>) => {
    void s.setDrawConfig({ defaults: { ...s.drawConfig.defaults, ...patch } });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5">
        <span className="text-sm font-semibold">{t("draw.settingsTitle")}</span>
        <span className="text-[10px] text-muted-foreground">{t("draw.engineHint")}</span>
      </div>

      <div className="flex items-center gap-2">
        <label htmlFor="draw-engine" className="text-xs text-muted-foreground w-28">
          {t("draw.engine")}:
        </label>
        <select
          id="draw-engine"
          value={s.drawConfig.engine}
          onChange={(e) => {
            const engine = e.target.value as DrawEngineSetting;
            const patch: { engine: DrawEngineSetting; baseUrl?: string } = { engine };
            // 首次切到本地服务时填默认端口，避免空输入框
            if (!s.drawConfig.baseUrl.trim()) {
              if (engine === "comfyui") patch.baseUrl = "http://127.0.0.1:8188";
              else if (engine === "sdwebui") patch.baseUrl = "http://127.0.0.1:7860";
            }
            void s.setDrawConfig(patch);
          }}
          className="px-2 py-1.5 text-xs bg-background border border-input rounded"
        >
          <option value="chat-model">{t("draw.engineChatModel")}</option>
          <option value="openai">{t("draw.engineOpenai")}</option>
          <option value="comfyui">{t("draw.engineComfyui")}</option>
          <option value="sdwebui">{t("draw.engineSdwebui")}</option>
        </select>
      </div>

      {/* ── 内置 stable-diffusion.cpp：随应用分发，不用装 ComfyUI ── */}
      {sd.bundledServer && (
        <div className="rounded-md border border-border p-2 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold">{t("draw.sdTitle")}</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] ${
                sd.starting
                  ? "bg-muted text-muted-foreground"
                  : sd.status.running
                    ? "bg-emerald-500/15 text-emerald-600"
                    : sd.status.error
                      ? "bg-destructive/15 text-destructive"
                      : "bg-muted text-muted-foreground"
              }`}
            >
              {sd.starting
                ? t("draw.sdStarting")
                : sd.status.running
                  ? t("draw.sdRunning", { port: sd.status.port ?? "?" })
                  : sd.status.error
                    ? t("draw.sdFailed")
                    : t("draw.sdStopped")}
            </span>
          </div>
          <div className="text-[10px] text-muted-foreground">{t("draw.sdSubtitle")}</div>

          <div className="flex items-center gap-2">
            <label htmlFor="sd-model-path" className="text-xs text-muted-foreground w-24 shrink-0">
              {t("draw.sdModel")}:
            </label>
            <input
              id="sd-model-path"
              value={sd.modelPath}
              onChange={(e) => void sd.setModelPath(e.target.value)}
              placeholder="C:\\...\\model.safetensors"
              className="flex-1 px-2 py-1.5 text-xs bg-background border border-input rounded"
            />
            <button
              onClick={() => void chooseSdModel()}
              className="px-2 py-1.5 text-xs border border-input rounded hover:bg-muted"
            >
              {t("draw.sdChoose")}
            </button>
          </div>

          <div className="flex items-center gap-2 pl-[6.5rem]">
            <button
              onClick={() => void sd.start()}
              disabled={sd.starting}
              className="px-2 py-1.5 text-xs border border-input rounded hover:bg-muted disabled:opacity-40"
            >
              {sd.starting ? t("draw.sdStarting") : t("draw.sdStart")}
            </button>
            <button
              onClick={() => void sd.stop()}
              disabled={!sd.status.running}
              className="px-2 py-1.5 text-xs border border-input rounded hover:bg-muted disabled:opacity-40"
            >
              {t("draw.sdStop")}
            </button>
            {sd.status.error && (
              <span className="text-[10px] text-destructive truncate">{sd.status.error}</span>
            )}
          </div>
        </div>
      )}

      {s.drawConfig.engine === "chat-model" ? (
        <p className="text-[10px] text-muted-foreground pl-[7.5rem]">{t("draw.needModel")}</p>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <label htmlFor="draw-base-url" className="text-xs text-muted-foreground w-28">
              {t("draw.baseUrl")}:
            </label>
            <input
              id="draw-base-url"
              value={s.drawConfig.baseUrl}
              onChange={(e) => void s.setDrawConfig({ baseUrl: e.target.value })}
              placeholder={
                s.drawConfig.engine === "comfyui"
                  ? "http://127.0.0.1:8188"
                  : s.drawConfig.engine === "sdwebui"
                    ? "http://127.0.0.1:7860"
                    : "https://api.openai.com"
              }
              className="flex-1 px-2 py-1.5 text-xs bg-background border border-input rounded"
            />
          </div>
          <div className="pl-[7.5rem] text-[10px] text-muted-foreground">
            {t("draw.baseUrlHint")}
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="draw-api-key" className="text-xs text-muted-foreground w-28">
              {t("draw.apiKey")}:
            </label>
            <input
              id="draw-api-key"
              type="password"
              value={s.drawConfig.apiKey}
              onChange={(e) => void s.setDrawConfig({ apiKey: e.target.value })}
              placeholder={t("draw.apiKeyHint")}
              className="flex-1 px-2 py-1.5 text-xs bg-background border border-input rounded"
            />
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="draw-model" className="text-xs text-muted-foreground w-28">
              {t("draw.model")}:
            </label>
            <input
              id="draw-model"
              value={s.drawConfig.model}
              onChange={(e) => void s.setDrawConfig({ model: e.target.value })}
              placeholder={t("draw.modelHint")}
              className="flex-1 px-2 py-1.5 text-xs bg-background border border-input rounded"
            />
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          onClick={() => void runDrawProbe()}
          disabled={drawTesting}
          className="px-3 py-1.5 text-xs border border-input rounded hover:bg-muted disabled:opacity-40"
        >
          {drawTesting ? t("draw.testing") : t("draw.test")}
        </button>
        {drawProbe && (
          <span
            role="status"
            className={`text-[11px] whitespace-pre-wrap ${
              drawProbe.kind === "error" ? "text-destructive" : "text-muted-foreground"
            }`}
          >
            {drawProbe.text}
          </span>
        )}
      </div>

      {s.drawConfig.engine === "comfyui" && (
        <div>
          <label htmlFor="draw-workflow" className="text-xs text-muted-foreground block mb-1">
            {t("draw.workflowJson")}
          </label>
          <textarea
            id="draw-workflow"
            value={s.drawConfig.comfyWorkflow}
            onChange={(e) => void s.setDrawConfig({ comfyWorkflow: e.target.value })}
            rows={5}
            placeholder={t("draw.workflowPlaceholder")}
            className="w-full px-2 py-1.5 text-xs font-mono bg-background border border-input rounded resize-y"
          />
          <div className="text-[10px] text-muted-foreground mt-0.5">{t("draw.workflowHint")}</div>
        </div>
      )}

      <div className="pt-3 border-t border-border space-y-2">
        <div className="text-xs font-medium">{t("draw.defaults")}</div>
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="draw-default-size" className="text-xs text-muted-foreground">
            {t("draw.size")}:
          </label>
          <input
            id="draw-default-size"
            list="draw-size-options"
            value={s.drawConfig.defaults.size}
            onChange={(e) => patchDrawDefaults({ size: e.target.value })}
            className="w-28 px-2 py-1.5 text-xs bg-background border border-input rounded"
          />
          <datalist id="draw-size-options">
            {["512x512", "768x768", "1024x1024", "1024x1536", "1536x1024"].map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>

          <label htmlFor="draw-default-steps" className="text-xs text-muted-foreground">
            {t("draw.steps")}:
          </label>
          <input
            id="draw-default-steps"
            type="number"
            min="1"
            step="1"
            value={s.drawConfig.defaults.steps}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n > 0) patchDrawDefaults({ steps: n });
            }}
            className="w-20 px-2 py-1.5 text-xs bg-background border border-input rounded"
          />

          <label htmlFor="draw-default-cfg" className="text-xs text-muted-foreground">
            {t("draw.cfg")}:
          </label>
          <input
            id="draw-default-cfg"
            type="number"
            min="0"
            step="0.1"
            value={s.drawConfig.defaults.cfgScale}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 0) patchDrawDefaults({ cfgScale: n });
            }}
            className="w-20 px-2 py-1.5 text-xs bg-background border border-input rounded"
          />

          <label htmlFor="draw-default-seed" className="text-xs text-muted-foreground">
            {t("draw.seed")}:
          </label>
          <input
            id="draw-default-seed"
            type="number"
            step="1"
            value={s.drawConfig.defaults.seed}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) patchDrawDefaults({ seed: Math.trunc(n) });
            }}
            className="w-24 px-2 py-1.5 text-xs bg-background border border-input rounded"
          />
          <span className="text-[10px] text-muted-foreground">{t("draw.seedHint")}</span>

          <label htmlFor="draw-default-sampler" className="text-xs text-muted-foreground">
            {t("draw.sampler")}:
          </label>
          <input
            id="draw-default-sampler"
            value={s.drawConfig.defaults.sampler}
            onChange={(e) => patchDrawDefaults({ sampler: e.target.value })}
            placeholder={t("draw.samplerHint")}
            className="w-32 px-2 py-1.5 text-xs bg-background border border-input rounded"
          />
        </div>
      </div>

      {/* 搭建指引：只给官方链接与命令示例，不做任何下载/启动动作 */}
      <div className="pt-3 border-t border-border space-y-1.5 text-[11px] text-muted-foreground">
        <div className="text-xs font-medium text-foreground">{t("draw.guide")}</div>
        <div>
          {t("draw.guideComfyDesc")} ·{" "}
          <a
            href="https://github.com/comfyanonymous/ComfyUI/releases"
            target="_blank"
            rel="noreferrer"
            className="text-primary underline"
          >
            {t("draw.download")}
          </a>{" "}
          · {t("draw.startCommand")}: <code>python main.py --listen 127.0.0.1 --port 8188</code>
          <div className="text-[10px]">{t("draw.startComfy")}</div>
        </div>
        <div>
          {t("draw.guideSdDesc")} ·{" "}
          <a
            href="https://github.com/AUTOMATIC1111/stable-diffusion-webui"
            target="_blank"
            rel="noreferrer"
            className="text-primary underline"
          >
            {t("draw.download")}
          </a>{" "}
          · {t("draw.startCommand")}: <code>webui-user.bat --api --listen --port 7860</code>
          <div className="text-[10px]">{t("draw.startSd")}</div>
        </div>
        <div>
          {t("draw.modelSources")}:{" "}
          <a
            href="https://civitai.com"
            target="_blank"
            rel="noreferrer"
            className="text-primary underline"
          >
            Civitai
          </a>{" "}
          ·{" "}
          <a
            href="https://huggingface.co/models"
            target="_blank"
            rel="noreferrer"
            className="text-primary underline"
          >
            Hugging Face
          </a>
        </div>
        <div className="text-[10px]">{t("draw.guideNote")}</div>
      </div>
    </div>
  );
}

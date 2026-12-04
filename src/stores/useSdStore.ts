import { create } from "zustand";
import {
  bundledRuntimes,
  dbGetSetting,
  dbSaveSetting,
  sdStart,
  sdStatus,
  sdStop,
} from "@/lib/tauri";
import { useSettingsStore } from "@/stores/useSettingsStore";
import type { SdStatus } from "@/types";

/** 设置键全局（无 scope）：运行时是机器级服务配置。 */
const KEY_SERVER_PATH = "sd_server_path";
const KEY_MODEL_PATH = "sd_model_path";
const KEY_PORT = "sd_port";

const IDLE_STATUS: SdStatus = { running: false };

function parseOptionalNumber(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

interface SdState {
  /** sd-server.exe 绝对路径；空串 = 用内置 */
  serverPath: string;
  /** .safetensors / .ckpt / .gguf 模型绝对路径 */
  modelPath: string;
  /** 端口；null = 自动分配 */
  port: number | null;
  /** 随应用分发的 sd-server.exe 路径；null = 没找到 */
  bundledServer: string | null;
  status: SdStatus;
  starting: boolean;
  loaded: boolean;
  load: () => Promise<void>;
  /** 检测内置二进制是否存在（打包后与开发模式都适用） */
  detectBundled: () => Promise<void>;
  setServerPath: (p: string) => Promise<void>;
  setModelPath: (p: string) => Promise<void>;
  /** 使用内置 sd-server（清空自定义路径） */
  useBundled: () => Promise<void>;
  /**
   * 启动内置 sd-server；成功后把绘图设置切到 sdwebui 引擎并指向新端口，
   * 因为 sd-server 兼容 /sdapi/v1/txt2img。
   */
  start: () => Promise<void>;
  stop: () => Promise<void>;
  refreshStatus: () => Promise<void>;
}

export const useSdStore = create<SdState>((set, get) => ({
  serverPath: "",
  modelPath: "",
  port: null,
  bundledServer: null,
  status: IDLE_STATUS,
  starting: false,
  loaded: false,

  load: async () => {
    try {
      const [serverPath, modelPath, port, status] = await Promise.all([
        dbGetSetting(KEY_SERVER_PATH),
        dbGetSetting(KEY_MODEL_PATH),
        dbGetSetting(KEY_PORT),
        sdStatus().catch(() => IDLE_STATUS),
      ]);
      set({
        serverPath: serverPath || "",
        modelPath: modelPath || "",
        port: parseOptionalNumber(port),
        status,
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },

  detectBundled: async () => {
    try {
      const runtimes = await bundledRuntimes();
      set({ bundledServer: runtimes.sdServer });
    } catch {
      set({ bundledServer: null });
    }
  },

  setServerPath: async (p) => {
    set({ serverPath: p });
    await dbSaveSetting(KEY_SERVER_PATH, p);
  },

  setModelPath: async (p) => {
    set({ modelPath: p });
    await dbSaveSetting(KEY_MODEL_PATH, p);
  },

  useBundled: async () => {
    set({ serverPath: "" });
    await dbSaveSetting(KEY_SERVER_PATH, "");
  },

  start: async () => {
    if (get().starting) return;
    const { serverPath, modelPath, port, bundledServer } = get();
    const model = modelPath.trim();
    if (!model) {
      set({
        status: { running: false, error: "请先选择模型文件（.safetensors / .ckpt / .gguf）" },
      });
      return;
    }
    const server = serverPath.trim() || bundledServer || "";
    if (!server) {
      set({ status: { running: false, error: "没找到内置 sd-server，请指定可执行文件路径" } });
      return;
    }

    set({ starting: true });
    try {
      await dbSaveSetting(KEY_MODEL_PATH, model);
      await dbSaveSetting(KEY_SERVER_PATH, serverPath.trim());
      const status = await sdStart({
        modelPath: model,
        serverPath: server,
        port,
      });
      set({ status, starting: false });
      if (status.running && typeof status.port === "number") {
        // sd-server 兼容 /sdapi/v1/txt2img —— 直接复用 sdwebui 引擎
        await useSettingsStore.getState().setDrawConfig({
          engine: "sdwebui",
          baseUrl: `http://127.0.0.1:${status.port}`,
        });
      }
    } catch (e) {
      set({ status: { running: false, error: String(e) }, starting: false });
    }
  },

  stop: async () => {
    try {
      await sdStop();
      set({ status: { ...IDLE_STATUS } });
    } catch (e) {
      set({ status: { running: false, error: String(e) } });
    } finally {
      set({ starting: false });
    }
  },

  refreshStatus: async () => {
    try {
      set({ status: await sdStatus() });
    } catch (e) {
      set({ status: { running: false, error: String(e) } });
    }
  },
}));

// lib/model-picker.ts — Topbar 模型选择的唯一实现。
//
// 为什么抽出来：旧 Header 里这段（服务商 / 子模型 / 拉取列表）与快捷键
// Alt+←/→ 共享同一套缓存与持久化语义。Topbar 接管后如果再复制一份，
// 两处迟早会出现「下拉显示 A、实际请求 B」的漂移。

import { useCallback, useEffect, useState } from "react";
import { useSettingsStore } from "@/stores/useSettingsStore";
import type { ModelConfig } from "@/types";
import {
  fetchModelsFromAPI,
  getCachedModels,
  getSubModels,
  setCachedModels,
} from "./model-presets";

export interface ModelPickerState {
  models: ModelConfig[];
  activeModel: string;
  activeProvider: ModelConfig | undefined;
  subModels: string[];
  subModel: string;
  fetching: boolean;
  /** 切换服务商（只持久化 active_model，不重写整张模型表） */
  selectProvider: (name: string) => void;
  /** 切换子模型（只重写该模型记录） */
  selectSubModel: (model: string) => void;
  /** 从服务商 API 拉取最新模型列表 */
  refresh: () => Promise<void>;
}

/**
 * 模型选择状态。调用方必须无条件调用（React hooks 规则），
 * 需要按面板显隐时把使用它的组件整体条件渲染。
 */
export function useModelPicker(): ModelPickerState {
  const models = useSettingsStore((s) => s.models);
  const activeModel = useSettingsStore((s) => s.activeModel);
  const activeProvider = models.find((m) => m.name === activeModel);
  const providerId = activeProvider?.provider || "";

  const [subModels, setSubModels] = useState<string[]>(
    () => getCachedModels(activeModel) || getSubModels(providerId)
  );
  const [subModel, setSubModel] = useState<string>(activeProvider?.model || "");
  const [fetching, setFetching] = useState(false);

  // 服务商/模型列表变化时重算子模型。setTimeout 0：避免在 effect 内同步
  // setState 触发级联渲染（与旧 Header 的写法保持一致）。
  useEffect(() => {
    const provider = models.find((m) => m.name === activeModel);
    const list = getCachedModels(activeModel) || getSubModels(provider?.provider || "");
    const id = window.setTimeout(() => {
      setSubModels(list);
      setSubModel(provider?.model || list[0] || "");
    }, 0);
    return () => window.clearTimeout(id);
  }, [activeModel, models]);

  const selectProvider = useCallback((name: string) => {
    useSettingsStore.getState().persistActiveModel(name);
  }, []);

  const selectSubModel = useCallback((model: string) => {
    const state = useSettingsStore.getState();
    const provider = state.models.find((m) => m.name === state.activeModel);
    if (!provider) return;
    state.updateModel(provider.name, { model });
    state.persistModel(provider.name);
  }, []);

  const refresh = useCallback(async () => {
    const state = useSettingsStore.getState();
    const provider = state.models.find((m) => m.name === state.activeModel);
    if (!provider || fetching) return;
    setFetching(true);
    try {
      const list = await fetchModelsFromAPI(provider.api_url, provider.api_key);
      setSubModels(list);
      setCachedModels(state.activeModel, list);
      const first = list[0];
      // 当前子模型不在新列表里时回落到第一个，并写回记录：只改本地 state
      // 会让下拉显示 A、请求仍发 B（旧 Header 的隐性问题）。
      if (first !== undefined && !list.includes(subModel)) {
        state.updateModel(provider.name, { model: first });
        state.persistModel(provider.name);
      }
    } catch {
      // 拉取失败保留本地预设（与旧 Header 行为一致）
    } finally {
      setFetching(false);
    }
  }, [fetching, subModel]);

  return {
    models,
    activeModel,
    activeProvider,
    subModels,
    subModel,
    fetching,
    selectProvider,
    selectSubModel,
    refresh,
  };
}

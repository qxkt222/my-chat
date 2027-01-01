// panels/skills/useSkills.ts — 技能面板控制器（W8-F）：boot 三态 / 内核连接态 / 选中详情 / 编辑草稿 / 写入动作。
// 视图组件（SkillsPanel / SkillList / SkillDetail / SkillEditor / NativeCatalogView）只读本 hook 的返回值并回调动作。
// 所有内核访问只经 PanelProps.kernel（kernel.rpc）；不 fetch、不 invoke。
// 约定：effect 体内不直接同步 setState（由事件处理器/异步回调负责）；loading 由派生状态得出。

import { useCallback, useEffect, useMemo, useState } from "react";
import type { KernelConnState } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createSkillsT, type SkillsT } from "./i18n";
import * as logic from "./logic";
import type {
  NativeCatalog,
  PanelErrorInfo,
  ProjectionStatus,
  SkillAllowlist,
  SkillDraft,
  SkillDraftErrors,
  SkillNotice,
  SkillView,
} from "./types";

export type SkillsTab = "store" | "native";

export interface SkillsBootState {
  state: "loading" | "ready" | "error";
  error: PanelErrorInfo | null;
}

interface AllowState {
  skillId: string;
  status: "loading" | "ready" | "error";
  allow: SkillAllowlist | null;
  error: PanelErrorInfo | null;
}

export interface SkillsController {
  t: SkillsT;
  kernelState: KernelConnState;
  kernelUsable: boolean;
  tab: SkillsTab;
  setTab: (tab: SkillsTab) => void;
  boot: SkillsBootState;
  skills: SkillView[];
  projection: ProjectionStatus | null;
  native: NativeCatalog | null;
  readOnly: boolean;
  search: string;
  setSearch: (value: string) => void;
  filtered: SkillView[];
  selectedId: string | null;
  detailSkill: SkillView | null;
  detailLoading: boolean;
  allow: SkillAllowlist | null;
  allowLoading: boolean;
  allowError: PanelErrorInfo | null;
  editor: SkillDraft | null;
  editorErrors: SkillDraftErrors;
  notice: SkillNotice | null;
  busy: boolean;
  pendingDelete: string | null;
  retryKernel: () => void;
  refresh: () => void;
  selectSkill: (id: string) => void;
  clearSelection: () => void;
  openNew: () => void;
  openEdit: (skill: SkillView) => void;
  closeEditor: () => void;
  patchDraft: (patch: Partial<SkillDraft>) => void;
  saveDraft: () => void;
  askDelete: (id: string) => void;
  cancelDelete: () => void;
  confirmDelete: (skill: SkillView) => void;
  toggleLite: (skill: SkillView) => void;
  regenerate: () => void;
}

function tabFromParams(params: URLSearchParams): SkillsTab {
  return params.get("tab") === "native" ? "native" : "store";
}

const INITIAL_BOOT: SkillsBootState = { state: "loading", error: null };

export function useSkills(props: PanelProps): SkillsController {
  const { kernel, i18n, params } = props;
  const t = useMemo<SkillsT>(() => createSkillsT(i18n), [i18n]);

  const [kernelState, setKernelState] = useState<KernelConnState>(() => kernel.status().state);
  const kernelUsable = logic.isKernelUsable(kernelState);

  const [tab, setTabState] = useState<SkillsTab>(() => tabFromParams(params));
  const [boot, setBoot] = useState<SkillsBootState>(INITIAL_BOOT);
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [projection, setProjection] = useState<ProjectionStatus | null>(null);
  const [native, setNative] = useState<NativeCatalog | null>(null);
  const [readOnly, setReadOnly] = useState(false);

  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailSkill, setDetailSkill] = useState<SkillView | null>(null);
  const [allowState, setAllowState] = useState<AllowState | null>(null);

  const [editor, setEditor] = useState<SkillDraft | null>(null);
  const [editorErrors, setEditorErrors] = useState<SkillDraftErrors>({});
  const [notice, setNotice] = useState<SkillNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const [reloadNonce, setReloadNonce] = useState(0);
  const [detailTick, setDetailTick] = useState(0);

  /** 用户触发（刷新/重试）：立即进入 loading 再重跑 boot effect。 */
  const refresh = useCallback((): void => {
    setBoot(INITIAL_BOOT);
    setReloadNonce((n) => n + 1);
  }, []);

  /** 写入后静默重拉列表/投影/原生目录（不闪全屏 loading）。 */
  const reloadSilently = useCallback((): void => {
    setReloadNonce((n) => n + 1);
  }, []);

  const retryKernel = useCallback((): void => {
    setKernelState(kernel.status().state);
    setBoot(INITIAL_BOOT);
    setReloadNonce((n) => n + 1);
  }, [kernel]);

  // 内核连接态订阅：恢复 ready/degraded 时由下方 boot effect 自动重新加载。
  useEffect(() => {
    return kernel.subscribeStatus((status) => {
      setKernelState(status.state);
    });
  }, [kernel]);

  // boot：list + projectionStatus + DSH 原生只读目录（原生目录不可用不阻断，返回 unavailable）。
  useEffect(() => {
    if (!kernelUsable) return;
    let stale = false;
    void (async () => {
      try {
        const [list, proj, catalog] = await Promise.all([
          api.listSkills(kernel),
          api.projectionStatus(kernel),
          api.listNativeSkills(kernel),
        ]);
        if (stale) return;
        setSkills(list);
        setProjection(proj);
        setNative(catalog);
        setBoot({ state: "ready", error: null });
      } catch (err) {
        if (stale) return;
        const info = api.describeRpcError(err);
        if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
        setBoot({ state: "error", error: info });
      }
    })();
    return () => {
      stale = true;
    };
  }, [kernel, kernelUsable, reloadNonce]);

  /** 统一处理动作错误：schema-too-new → 只读；其余按错误码文案提示。 */
  const reportActionError = useCallback(
    (err: unknown): void => {
      const info = api.describeRpcError(err);
      if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
      setNotice({ kind: "error", text: logic.describeSkillError(t, info) });
    },
    [t]
  );

  // 详情：get（含 legacy 原始旧字段）+ toolAllowlist（结果写入 allowState；loading 由派生得到）。
  useEffect(() => {
    if (!kernelUsable || selectedId === null) return;
    let stale = false;
    const id = selectedId;
    api.getSkill(kernel, id).then(
      (skill) => {
        if (stale) return;
        if (skill === null) {
          setSelectedId(null);
          setDetailSkill(null);
          setNotice({
            kind: "error",
            text: logic.describeSkillError(t, { code: "skillStore/not-found", message: "" }),
          });
          return;
        }
        setDetailSkill(skill);
      },
      (err: unknown) => {
        if (stale) return;
        const info = api.describeRpcError(err);
        if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
        setSelectedId(null);
        setDetailSkill(null);
        setNotice({ kind: "error", text: logic.describeSkillError(t, info) });
      }
    );
    api.toolAllowlist(kernel, id).then(
      (result) => {
        if (stale) return;
        setAllowState({ skillId: id, status: "ready", allow: result, error: null });
      },
      (err: unknown) => {
        if (stale) return;
        setAllowState({
          skillId: id,
          status: "error",
          allow: null,
          error: api.describeRpcError(err),
        });
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, kernelUsable, selectedId, reloadNonce, detailTick, t]);

  const filtered = useMemo(() => logic.filterSkills(skills, search), [skills, search]);

  const setTab = useCallback((next: SkillsTab): void => {
    setTabState(next);
  }, []);

  const selectSkill = useCallback((id: string): void => {
    setEditor(null);
    setEditorErrors({});
    setPendingDelete(null);
    setDetailSkill(null);
    setAllowState({ skillId: id, status: "loading", allow: null, error: null });
    setSelectedId(id);
  }, []);

  const clearSelection = useCallback((): void => {
    setSelectedId(null);
    setDetailSkill(null);
    setAllowState(null);
    setEditor(null);
    setEditorErrors({});
    setPendingDelete(null);
  }, []);

  const openNew = useCallback((): void => {
    setSelectedId(null);
    setDetailSkill(null);
    setAllowState(null);
    setEditorErrors({});
    setPendingDelete(null);
    setNotice(null);
    setTabState("store");
    setEditor(logic.emptyDraft());
  }, []);

  const openEdit = useCallback((skill: SkillView): void => {
    setEditorErrors({});
    setPendingDelete(null);
    setNotice(null);
    setEditor(logic.draftFromSkill(skill));
  }, []);

  const closeEditor = useCallback((): void => {
    setEditor(null);
    setEditorErrors({});
  }, []);

  const patchDraft = useCallback((patch: Partial<SkillDraft>): void => {
    setEditor((prev) => (prev === null ? prev : { ...prev, ...patch }));
    setEditorErrors((prev) => {
      const next = { ...prev };
      if (patch.name !== undefined) delete next.name;
      if (patch.temperature !== undefined) delete next.temperature;
      return next;
    });
  }, []);

  const saveDraft = useCallback((): void => {
    if (editor === null || busy || readOnly) return;
    const errors = logic.validateDraft(editor);
    setEditorErrors(errors);
    if (errors.name !== undefined || errors.temperature !== undefined) return;
    let payload;
    try {
      payload = logic.draftToSavePayload(editor);
    } catch {
      return;
    }
    setBusy(true);
    api
      .saveSkill(kernel, payload)
      .then((result) => {
        setEditor(null);
        setEditorErrors({});
        setDetailSkill(null);
        setAllowState({
          skillId: result.skill.id,
          status: "loading",
          allow: null,
          error: null,
        });
        setSelectedId(result.skill.id);
        if (result.projection.ok) {
          setNotice({
            kind: "ok",
            text: t("panel.skills.editor.saved", { name: result.skill.name }),
          });
        } else {
          setNotice({
            kind: "error",
            text: t("panel.skills.editor.savedProjectionFailed", {
              name: result.skill.name,
              message: result.projection.error ?? "",
            }),
          });
        }
        reloadSilently();
      })
      .catch((err: unknown) => {
        reportActionError(err);
      })
      .finally(() => {
        setBusy(false);
      });
  }, [editor, busy, readOnly, kernel, reloadSilently, reportActionError, t]);

  const askDelete = useCallback((id: string): void => {
    setPendingDelete(id);
  }, []);

  const cancelDelete = useCallback((): void => {
    setPendingDelete(null);
  }, []);

  const confirmDelete = useCallback(
    (skill: SkillView): void => {
      if (busy || readOnly) return;
      setBusy(true);
      setPendingDelete(null);
      api
        .deleteSkill(kernel, skill.id)
        .then((result) => {
          if (!result.deleted) {
            setNotice({
              kind: "error",
              text: logic.describeSkillError(t, { code: "skillStore/not-found", message: "" }),
            });
            return;
          }
          if (selectedId === skill.id) {
            setSelectedId(null);
            setDetailSkill(null);
            setAllowState(null);
            setEditor(null);
          }
          setNotice({
            kind: "ok",
            text: t("panel.skills.deleted", { name: skill.name }),
          });
          reloadSilently();
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, selectedId, reloadSilently, reportActionError, t]
  );

  const toggleLite = useCallback(
    (skill: SkillView): void => {
      if (busy || readOnly) return;
      setBusy(true);
      api
        .saveSkill(kernel, logic.skillPayloadFromView(skill, { liteEnabled: !skill.liteEnabled }))
        .then((result) => {
          setSkills((prev) =>
            prev.map((item) => (item.id === result.skill.id ? result.skill : item))
          );
          setDetailSkill(result.skill);
          setNotice({ kind: "ok", text: t("panel.skills.toggleLiteDone") });
          setDetailTick((n) => n + 1);
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, reportActionError, t]
  );

  const regenerate = useCallback((): void => {
    if (busy || readOnly) return;
    setBusy(true);
    api
      .regenerateSkills(kernel)
      .then((result) => {
        setNotice({
          kind: "ok",
          text: t("panel.skills.regenerateDone", {
            written: result.written,
            unchanged: result.unchanged,
            removed: result.removed.length,
          }),
        });
        reloadSilently();
      })
      .catch((err: unknown) => {
        reportActionError(err);
      })
      .finally(() => {
        setBusy(false);
      });
  }, [busy, readOnly, kernel, reloadSilently, reportActionError, t]);

  const allowCurrent = allowState !== null && allowState.skillId === selectedId ? allowState : null;

  return {
    t,
    kernelState,
    kernelUsable,
    tab,
    setTab,
    boot,
    skills,
    projection,
    native,
    readOnly,
    search,
    setSearch,
    filtered,
    selectedId,
    detailSkill,
    detailLoading: selectedId !== null && detailSkill === null,
    allow: allowCurrent?.allow ?? null,
    allowLoading:
      selectedId !== null && (allowCurrent === null || allowCurrent.status === "loading"),
    allowError: allowCurrent?.status === "error" ? allowCurrent.error : null,
    editor,
    editorErrors,
    notice,
    busy,
    pendingDelete,
    retryKernel,
    refresh,
    selectSkill,
    clearSelection,
    openNew,
    openEdit,
    closeEditor,
    patchDraft,
    saveDraft,
    askDelete,
    cancelDelete,
    confirmDelete,
    toggleLite,
    regenerate,
  };
}

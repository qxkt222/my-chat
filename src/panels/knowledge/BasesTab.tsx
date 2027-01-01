// panels/knowledge/BasesTab.tsx — 「知识库」tab：知识库列表/新建/编辑/删除 + 文档列表/分块预览/
// 重建索引/删除 + 文件导入（host.dialog.openFile + host.fs.readText → knowledge/indexDocument）与粘贴文本导入。
// 数据源：knowledge/listBases · createBase · updateBase · deleteBase · listDocuments · getDocument · listChunks ·
// indexDocument · deleteDocument · reembedKeyword · stats（wire 形状见 api.ts 头注）。
// 导入路由：文本类 → host.fs.readText 直读；PDF/DOCX（等可提取格式）→ host.docs.extractDocumentText；
// 图片 → host.docs.ocrImage（本地 tesseract；未装 → host/unavailable 友好降级）；host/unsupported / host/denied 均给出提示。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Plus, RefreshCw, Upload } from "lucide-react";
import { Button, Input, Tag } from "@/ui/primitives";
import { ErrorState, LoadingState } from "@/ui/kit";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import type { PanelNavigate } from "../types";
import * as api from "./api";
import * as logic from "./logic";
import { DegradeView } from "./DegradeView";
import type { KnowledgeT } from "./i18n";
import type {
  ChunkMeta,
  DegradeKind,
  DocumentSummary,
  KnowledgeBase,
  KnowledgeErrorInfo,
  KnowledgeStats,
  Notice,
} from "./types";
import css from "./knowledge.module.css";

export interface BasesTabProps {
  kernel: KernelClient;
  host: PanelHostApi;
  navigate: PanelNavigate;
  t: KnowledgeT;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return err === undefined ? "" : String(err);
}

/** host.docs 错误 → 用户可读提示（host/unsupported / host/denied / host/unavailable 各自文案；保留 code）。 */
function hostDocsErrorText(err: unknown, fileKind: "doc" | "image", t: KnowledgeT): string {
  const info = logic.classifyHostDocsError(err);
  const raw = info.message !== "" ? info.message : logic.describeError(err);
  if (info.kind === "unsupported")
    return t("panel.knowledge.import.unsupportedByHost", { message: raw });
  if (info.kind === "denied") return t("panel.knowledge.import.denied", { message: raw });
  const key =
    fileKind === "image"
      ? "panel.knowledge.import.ocrFailed"
      : "panel.knowledge.import.extractFailed";
  return t(key, { message: logic.describeError(err) });
}

export function BasesTab({ kernel, host, navigate, t }: BasesTabProps): ReactNode {
  // ── 列表 / 统计 ──
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [stats, setStats] = useState<KnowledgeStats | null>(null);
  const [loadError, setLoadError] = useState<KnowledgeErrorInfo | null>(null);
  const [degrade, setDegrade] = useState<DegradeKind>(null);
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  // ── 选中 / 编辑 / 删除 ──
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDeleteBase, setPendingDeleteBase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  // ── 文档 / 分块 ──
  // 以「键 + 结果」保存异步读取（渲染期按当前键判定 loading/ready/error），effect 内不直接 setState。
  const [docsState, setDocsState] = useState<{
    key: string;
    status: "ready" | "error";
    docs: DocumentSummary[];
    error: KnowledgeErrorInfo | null;
  }>({ key: "", status: "ready", docs: [], error: null });
  const [docsNonce, setDocsNonce] = useState(0);
  const docSeq = useRef(0);
  const [pendingDeleteDoc, setPendingDeleteDoc] = useState<string | null>(null);
  const [reindexing, setReindexing] = useState<string | null>(null);
  const [chunksFor, setChunksFor] = useState<DocumentSummary | null>(null);
  const [chunksState, setChunksState] = useState<{
    key: string;
    status: "ready" | "error";
    chunks: ChunkMeta[];
    error: KnowledgeErrorInfo | null;
  }>({ key: "", status: "ready", chunks: [], error: null });
  const chunkSeq = useRef(0);
  const [chunksNonce, setChunksNonce] = useState(0);

  // ── 导入 / 索引参数 ──
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteName, setPasteName] = useState("");
  const [pasteContent, setPasteContent] = useState("");
  const [chunkSize, setChunkSize] = useState(String(logic.DEFAULT_CHUNK_SIZE));
  const [overlap, setOverlap] = useState(String(logic.DEFAULT_OVERLAP));
  const [provider, setProvider] = useState<"keyword" | "openai">("keyword");
  const [embedBaseUrl, setEmbedBaseUrl] = useState("");
  const [embedModel, setEmbedModel] = useState("");
  const [embedCred, setEmbedCred] = useState("");
  const [indexing, setIndexing] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const reload = useCallback((): void => {
    setStatus("loading");
    setNonce((n) => n + 1);
  }, []);

  const reloadDocs = useCallback((): void => {
    setDocsNonce((n) => n + 1);
  }, []);

  // 拉取知识库列表 + 全局统计。
  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    api.listBases(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        setBases(res);
        setStatus("ready");
        setLoadError(null);
        setDegrade((cur) => (cur === "kernel" || cur === "schemaTooNew" ? null : cur));
      },
      (err: unknown) => {
        if (stale || seq.current !== mine) return;
        const info = logic.toErrorInfo(err);
        setLoadError(info);
        setDegrade(logic.classifyDegrade(info.code, info.message));
        setStatus("error");
      }
    );
    api.stats(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        setStats(res);
      },
      () => {
        // 统计失败不阻断列表（非关键路径）
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const selectedBase = useMemo<KnowledgeBase | null>(() => {
    if (bases.length === 0) return null;
    return bases.find((b) => b.id === selectedId) ?? bases[0] ?? null;
  }, [bases, selectedId]);
  const activeId = selectedBase?.id ?? null;
  const readOnly = degrade === "schemaTooNew";

  // 文档列表派生状态：键 = `<kbId>#<nonce>`；键不匹配当前组合 → 视作加载中。
  const docsKey = activeId === null ? "" : `${activeId}#${docsNonce}`;
  const docsFresh = activeId !== null && docsState.key === docsKey;
  const docsStatus: "idle" | "loading" | "ready" | "error" =
    activeId === null ? "idle" : !docsFresh ? "loading" : docsState.status;
  const docs: DocumentSummary[] = docsFresh && docsState.status === "ready" ? docsState.docs : [];
  const docsError: KnowledgeErrorInfo | null = docsFresh ? docsState.error : null;

  // 分块预览派生状态：键 = `<kbId>#<filename>#<nonce>`。
  const chunkKey =
    chunksFor === null || activeId === null
      ? ""
      : `${activeId}#${chunksFor.filename}#${chunksNonce}`;
  const chunksFresh = chunkKey !== "" && chunksState.key === chunkKey;
  const chunksStatus: "idle" | "loading" | "ready" | "error" =
    chunksFor === null ? "idle" : !chunksFresh ? "loading" : chunksState.status;
  const chunks: ChunkMeta[] =
    chunksFresh && chunksState.status === "ready" ? chunksState.chunks : [];
  const chunksError: KnowledgeErrorInfo | null = chunksFresh ? chunksState.error : null;

  // 选中知识库的文档列表。
  useEffect(() => {
    if (activeId === null) return;
    let stale = false;
    const mine = ++docSeq.current;
    const key = `${activeId}#${docsNonce}`;
    api.listDocuments(kernel, activeId).then(
      (res) => {
        if (stale || docSeq.current !== mine) return;
        setDocsState({ key, status: "ready", docs: res, error: null });
      },
      (err: unknown) => {
        if (stale || docSeq.current !== mine) return;
        const info = logic.toErrorInfo(err);
        setDocsState({ key, status: "error", docs: [], error: info });
        const dg = logic.classifyDegrade(info.code, info.message);
        if (dg !== null) setDegrade(dg);
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, activeId, docsNonce]);

  // 分块预览（取该库全部 chunk 元数据后按文档 fileId / legacyFileId 在客户端过滤）。
  useEffect(() => {
    if (chunksFor === null || activeId === null) return;
    let stale = false;
    const mine = ++chunkSeq.current;
    const key = `${activeId}#${chunksFor.filename}#${chunksNonce}`;
    const target = chunksFor;
    api.listChunks(kernel, activeId).then(
      (all) => {
        if (stale || chunkSeq.current !== mine) return;
        const mineChunks = all.filter(
          (c) =>
            c.fileId === target.filename ||
            (target.legacyFileId !== null && c.fileId === target.legacyFileId)
        );
        setChunksState({ key, status: "ready", chunks: mineChunks, error: null });
      },
      (err: unknown) => {
        if (stale || chunkSeq.current !== mine) return;
        setChunksState({ key, status: "error", chunks: [], error: logic.toErrorInfo(err) });
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, activeId, chunksFor, chunksNonce]);

  // ── 知识库操作 ──────────────────────────────────────────────────────────────

  const openCreate = (): void => {
    setNotice(null);
    setFormError(null);
    setEditingId(null);
    setPendingDeleteBase(null);
    setNewName("");
    setNewDesc("");
    setCreating(true);
  };

  const submitCreate = async (): Promise<void> => {
    const name = newName.trim();
    if (name === "") {
      setFormError(t("panel.knowledge.bases.nameRequired"));
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const description = newDesc.trim();
      const base = await api.createBase(
        kernel,
        description === "" ? { name } : { name, description }
      );
      if (base === null) throw new Error("knowledge/createBase returned an invalid base");
      setCreating(false);
      setNewName("");
      setNewDesc("");
      setSelectedId(base.id);
      setChunksFor(null);
      setNotice({ kind: "ok", text: t("panel.knowledge.bases.created", { name: base.name }) });
      setDocsNonce((n) => n + 1);
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setFormError(logic.describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (base: KnowledgeBase): void => {
    setNotice(null);
    setFormError(null);
    setCreating(false);
    setPendingDeleteBase(null);
    setEditingId(base.id);
    setEditName(base.name);
    setEditDesc(base.description);
  };

  const submitEdit = async (base: KnowledgeBase): Promise<void> => {
    const name = editName.trim();
    if (name === "") {
      setFormError(t("panel.knowledge.bases.nameRequired"));
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const updated = await api.updateBase(kernel, base.id, { name, description: editDesc.trim() });
      setEditingId(null);
      setNotice({
        kind: "ok",
        text: t("panel.knowledge.bases.updated", { name: updated?.name ?? name }),
      });
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setFormError(logic.describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteBase = async (base: KnowledgeBase): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.deleteBase(kernel, base.id);
      setPendingDeleteBase(null);
      if (selectedId === base.id) setSelectedId(null);
      if (chunksFor !== null) {
        setChunksFor(null);
      }
      setNotice({
        kind: "ok",
        text: t("panel.knowledge.bases.deleted", {
          name: base.name,
          docs: res.deletedDocuments,
          chunks: res.deletedChunks,
        }),
      });
      setDocsNonce((n) => n + 1);
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.knowledge.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setBusy(false);
    }
  };

  // ── 导入 / 重建索引 ──────────────────────────────────────────────────────────

  const buildOptions = (
    chunkSizeNum: number,
    overlapNum: number
  ): ReturnType<typeof logic.buildIndexOptions> => {
    const embed =
      provider === "openai"
        ? logic.buildEmbedConfig({
            baseURL: embedBaseUrl,
            model: embedModel,
            credentialRef: embedCred,
          })
        : undefined;
    return logic.buildIndexOptions(chunkSizeNum, overlapNum, provider, embed);
  };

  const doIndex = async (fileId: string, content: string): Promise<void> => {
    if (activeId === null) {
      setImportError(t("panel.knowledge.import.noBase"));
      return;
    }
    const validated = logic.validateChunkOptions(chunkSize, overlap);
    if (!validated.ok) {
      setImportError(t("panel.knowledge.import.invalidOptions"));
      return;
    }
    setIndexing(true);
    setImportError(null);
    try {
      const res = await api.indexDocument(
        kernel,
        activeId,
        fileId,
        content,
        buildOptions(validated.chunkSize, validated.overlap)
      );
      setNotice({
        kind: "ok",
        text: t("panel.knowledge.import.imported", {
          name: fileId,
          chunks: res.chunkCount,
          provider: res.provider,
          dim: res.dim,
        }),
      });
      setImportError(null);
      setDegrade((cur) => (cur === "credential" ? null : cur));
      setPasteName("");
      setPasteContent("");
      setPasteOpen(false);
      setDocsNonce((n) => n + 1);
      setNonce((n) => n + 1);
      if (chunksFor !== null && chunksFor.filename === fileId) setChunksNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setImportError(logic.describeError(err));
    } finally {
      setIndexing(false);
    }
  };

  const pickFile = async (): Promise<void> => {
    setImportError(null);
    setNotice(null);
    if (activeId === null) {
      setImportError(t("panel.knowledge.import.noBase"));
      return;
    }
    let picked = "";
    try {
      picked = await host.dialog.openFile({
        filters: [
          {
            name: t("panel.knowledge.import.filterName"),
            extensions: [...logic.textExtensionFilters(), ...logic.HOST_EXTRACTION_EXTENSIONS],
          },
        ],
      });
    } catch (err) {
      setImportError(t("panel.knowledge.import.hostUnavailable", { message: messageOf(err) }));
      return;
    }
    if (picked === "") return;
    const kind = logic.classifyFilePath(picked);
    if (kind === "unsupported") {
      setImportError(
        t("panel.knowledge.import.unsupported", {
          ext: logic.fileExtension(picked) || "?",
          list: logic.supportedTextList(),
        })
      );
      return;
    }
    let content: string;
    if (kind === "text") {
      // 纯文本直读：host.fs.readText（外部路径由 Rust read_file 的 pick_file 令牌准入）。
      try {
        content = await host.fs.readText(picked);
      } catch (err) {
        setImportError(t("panel.knowledge.import.pickFailed", { message: messageOf(err) }));
        return;
      }
    } else {
      // PDF/DOCX（doc）→ host.docs.extractDocumentText；图片（image）→ host.docs.ocrImage。
      // 错误码归一语义见 src/host/index.ts normalizeHostError：host/unsupported | host/denied | host/unavailable | host/not-tauri。
      try {
        content =
          kind === "image"
            ? await host.docs.ocrImage(picked)
            : await host.docs.extractDocumentText(picked);
      } catch (err) {
        setImportError(hostDocsErrorText(err, kind, t));
        return;
      }
    }
    if (content.trim() === "") {
      setImportError(
        kind === "text"
          ? t("panel.knowledge.import.contentRequired")
          : t("panel.knowledge.import.noText")
      );
      return;
    }
    await doIndex(logic.fileNameFromPath(picked), content);
  };

  const submitPaste = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setImportError(null);
    setNotice(null);
    const name = pasteName.trim();
    if (name === "") {
      setImportError(t("panel.knowledge.import.filenameRequired"));
      return;
    }
    if (pasteContent.trim() === "") {
      setImportError(t("panel.knowledge.import.contentRequired"));
      return;
    }
    await doIndex(name, pasteContent);
  };

  const reindexDoc = async (doc: DocumentSummary): Promise<void> => {
    if (activeId === null) return;
    setNotice(null);
    setImportError(null);
    const validated = logic.validateChunkOptions(chunkSize, overlap);
    if (!validated.ok) {
      setNotice({ kind: "error", text: t("panel.knowledge.import.invalidOptions") });
      return;
    }
    setReindexing(doc.filename);
    try {
      const full = await api.getDocument(kernel, doc.id);
      if (full === null || full.content.trim() === "") {
        setNotice({ kind: "error", text: t("panel.knowledge.docs.reindexNoContent") });
        return;
      }
      const res = await api.indexDocument(
        kernel,
        activeId,
        doc.filename,
        full.content,
        buildOptions(validated.chunkSize, validated.overlap)
      );
      setDegrade((cur) => (cur === "credential" ? null : cur));
      setNotice({
        kind: "ok",
        text: t("panel.knowledge.docs.reindexed", { name: doc.filename, chunks: res.chunkCount }),
      });
      setDocsNonce((n) => n + 1);
      setNonce((n) => n + 1);
      if (chunksFor !== null && chunksFor.filename === doc.filename) setChunksNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.knowledge.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setReindexing(null);
    }
  };

  const confirmDeleteDoc = async (doc: DocumentSummary): Promise<void> => {
    if (activeId === null) return;
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.deleteDocument(kernel, activeId, doc.filename);
      setPendingDeleteDoc(null);
      if (chunksFor !== null && chunksFor.filename === doc.filename) setChunksFor(null);
      setNotice({
        kind: "ok",
        text: t("panel.knowledge.docs.deleted", { name: doc.filename, chunks: res.deletedChunks }),
      });
      setDocsNonce((n) => n + 1);
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.knowledge.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setBusy(false);
    }
  };

  const runReembed = async (): Promise<void> => {
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.reembedKeyword(kernel, activeId ?? undefined);
      setNotice({
        kind: "ok",
        text: t("panel.knowledge.reembed.done", { updated: res.updated, skipped: res.skipped }),
      });
      setNonce((n) => n + 1);
      setDocsNonce((n) => n + 1);
      if (chunksFor !== null) setChunksNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.knowledge.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setBusy(false);
    }
  };

  // ── 渲染 ────────────────────────────────────────────────────────────────────

  if (degrade === "kernel" && status === "error") {
    return (
      <div className={css.body} data-testid="knowledge-bases-tab">
        <DegradeView kind="kernel" t={t} onRetry={reload} testId="knowledge-degrade-kernel" />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="knowledge-bases-tab">
      {degrade !== null ? (
        <DegradeView
          kind={degrade}
          t={t}
          navigate={navigate}
          onRetry={reload}
          testId={`knowledge-degrade-${degrade}`}
        />
      ) : null}

      {notice !== null ? (
        <p
          className={css.notice}
          data-kind={notice.kind}
          data-testid="knowledge-notice"
          role={notice.kind === "error" ? "alert" : "status"}
        >
          <span>{notice.text}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setNotice(null);
            }}
          >
            ×
          </Button>
        </p>
      ) : null}

      {status === "loading" ? (
        <LoadingState label={t("panel.knowledge.loading")} testId="knowledge-bases-loading" />
      ) : status === "error" ? (
        degrade !== null ? null : (
          <ErrorState
            title={t("panel.knowledge.loadFailed")}
            code={loadError?.code ?? ""}
            message={loadError?.message ?? ""}
            testId="knowledge-bases-error"
            actions={
              <Button
                size="sm"
                variant="outline"
                data-testid="knowledge-bases-retry"
                onClick={reload}
              >
                {t("panel.knowledge.retry")}
              </Button>
            }
          />
        )
      ) : (
        <>
          {stats !== null ? (
            <section
              className={css.statsGrid}
              data-testid="knowledge-stats"
              aria-label={t("panel.knowledge.statusLabel")}
            >
              <div className={css.stat}>
                <span className={css.statLabel}>{t("panel.knowledge.stats.bases")}</span>
                <span className={css.statValue} data-testid="knowledge-stat-bases">
                  {stats.bases}
                </span>
              </div>
              <div className={css.stat}>
                <span className={css.statLabel}>{t("panel.knowledge.stats.documents")}</span>
                <span className={css.statValue} data-testid="knowledge-stat-documents">
                  {stats.documents}
                </span>
              </div>
              <div className={css.stat}>
                <span className={css.statLabel}>{t("panel.knowledge.stats.chunks")}</span>
                <span className={css.statValue} data-testid="knowledge-stat-chunks">
                  {stats.chunks}
                </span>
              </div>
              <div className={css.stat}>
                <span className={css.statLabel}>{t("panel.knowledge.stats.embedded")}</span>
                <span className={css.statValue} data-testid="knowledge-stat-embedded">
                  {stats.embeddedChunks}
                </span>
              </div>
              <div className={css.stat}>
                <span className={css.statLabel}>{t("panel.knowledge.stats.providers")}</span>
                <span className={css.statValue} data-testid="knowledge-stat-providers">
                  {Object.keys(stats.chunksByProvider).length === 0
                    ? t("panel.knowledge.stats.none")
                    : Object.entries(stats.chunksByProvider)
                        .map(([providerName, count]) => `${providerName}: ${count}`)
                        .join(" · ")}
                </span>
              </div>
            </section>
          ) : null}

          <div className={css.columns}>
            {/* 左列：知识库列表 */}
            <div className={css.col}>
              <div className={css.card} data-testid="knowledge-bases-card">
                <div className={css.sectionHeader}>
                  <h3 className={css.cardTitle}>{t("panel.knowledge.bases.title")}</h3>
                  <span className={css.count} data-testid="knowledge-bases-count">
                    {t("panel.knowledge.bases.count", { n: bases.length })}
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Plus size={14} />}
                    data-testid="knowledge-base-new"
                    disabled={readOnly || busy}
                    onClick={openCreate}
                  >
                    {t("panel.knowledge.bases.new")}
                  </Button>
                </div>

                {creating ? (
                  <form
                    className={css.card}
                    data-testid="knowledge-base-create-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitCreate();
                    }}
                  >
                    <div className={css.formGrid}>
                      <div className={css.field}>
                        <label className={css.label} htmlFor="knowledge-new-name">
                          {t("panel.knowledge.bases.name")}
                        </label>
                        <Input
                          id="knowledge-new-name"
                          data-testid="knowledge-base-name"
                          value={newName}
                          placeholder={t("panel.knowledge.bases.namePlaceholder")}
                          onChange={(event) => setNewName(event.target.value)}
                        />
                      </div>
                      <div className={css.field}>
                        <label className={css.label} htmlFor="knowledge-new-desc">
                          {t("panel.knowledge.bases.description")}
                        </label>
                        <Input
                          id="knowledge-new-desc"
                          data-testid="knowledge-base-desc"
                          value={newDesc}
                          placeholder={t("panel.knowledge.bases.descriptionPlaceholder")}
                          onChange={(event) => setNewDesc(event.target.value)}
                        />
                      </div>
                    </div>
                    {formError !== null ? (
                      <p className={css.formError} data-testid="knowledge-base-form-error">
                        {formError}
                      </p>
                    ) : null}
                    <div className={css.formActions}>
                      <Button
                        size="sm"
                        variant="primary"
                        type="submit"
                        data-testid="knowledge-base-create-submit"
                        disabled={busy}
                      >
                        {t("panel.knowledge.bases.create")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid="knowledge-base-create-cancel"
                        onClick={() => {
                          setCreating(false);
                          setFormError(null);
                        }}
                      >
                        {t("panel.knowledge.cancel")}
                      </Button>
                    </div>
                  </form>
                ) : null}

                {bases.length === 0 ? (
                  <div className={css.emptyBox} data-testid="knowledge-bases-empty">
                    <strong>{t("panel.knowledge.bases.empty.title")}</strong>
                    <span>{t("panel.knowledge.bases.empty.desc")}</span>
                  </div>
                ) : (
                  <ul className={css.list} data-testid="knowledge-bases-list">
                    {bases.map((base) => {
                      const isActive = selectedBase?.id === base.id;
                      return (
                        <li
                          key={base.id}
                          className={`${css.row} ${isActive ? css.rowSelected : ""}`}
                          data-testid={`knowledge-base-${base.id}`}
                        >
                          {editingId === base.id ? (
                            <form
                              className={css.rowMain}
                              data-testid={`knowledge-base-edit-form-${base.id}`}
                              onSubmit={(event) => {
                                event.preventDefault();
                                void submitEdit(base);
                              }}
                            >
                              <div className={css.formGrid}>
                                <div className={css.field}>
                                  <label
                                    className={css.label}
                                    htmlFor={`knowledge-edit-name-${base.id}`}
                                  >
                                    {t("panel.knowledge.bases.name")}
                                  </label>
                                  <Input
                                    id={`knowledge-edit-name-${base.id}`}
                                    data-testid={`knowledge-base-edit-name-${base.id}`}
                                    value={editName}
                                    onChange={(event) => setEditName(event.target.value)}
                                  />
                                </div>
                                <div className={css.field}>
                                  <label
                                    className={css.label}
                                    htmlFor={`knowledge-edit-desc-${base.id}`}
                                  >
                                    {t("panel.knowledge.bases.description")}
                                  </label>
                                  <Input
                                    id={`knowledge-edit-desc-${base.id}`}
                                    data-testid={`knowledge-base-edit-desc-${base.id}`}
                                    value={editDesc}
                                    onChange={(event) => setEditDesc(event.target.value)}
                                  />
                                </div>
                              </div>
                              {formError !== null ? (
                                <p
                                  className={css.formError}
                                  data-testid={`knowledge-base-edit-error-${base.id}`}
                                >
                                  {formError}
                                </p>
                              ) : null}
                              <div className={css.formActions}>
                                <Button
                                  size="sm"
                                  variant="primary"
                                  type="submit"
                                  data-testid={`knowledge-base-edit-save-${base.id}`}
                                  disabled={busy}
                                >
                                  {t("panel.knowledge.bases.saveEdit")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-testid={`knowledge-base-edit-cancel-${base.id}`}
                                  onClick={() => {
                                    setEditingId(null);
                                    setFormError(null);
                                  }}
                                >
                                  {t("panel.knowledge.cancel")}
                                </Button>
                              </div>
                            </form>
                          ) : (
                            <>
                              <button
                                type="button"
                                className={css.rowButton}
                                aria-pressed={isActive}
                                data-testid={`knowledge-base-select-${base.id}`}
                                onClick={() => {
                                  setSelectedId(base.id);
                                  setChunksFor(null);
                                  setPendingDeleteDoc(null);
                                  setPendingDeleteBase(null);
                                }}
                              >
                                <span className={css.rowTitleLine}>
                                  <span className={css.rowTitle}>{base.name}</span>
                                  {base.verified ? (
                                    <Tag tone="success">{t("panel.knowledge.bases.verified")}</Tag>
                                  ) : null}
                                </span>
                                {base.description !== "" ? (
                                  <span className={css.rowSub}>{base.description}</span>
                                ) : null}
                                <span className={css.rowSub}>
                                  {t("panel.knowledge.bases.createdAt", {
                                    time: logic.formatTime(base.createdAt),
                                  })}
                                </span>
                              </button>
                              <div className={css.rowActions}>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  data-testid={`knowledge-base-edit-${base.id}`}
                                  disabled={readOnly || busy}
                                  onClick={() => startEdit(base)}
                                >
                                  {t("panel.knowledge.edit")}
                                </Button>
                                {pendingDeleteBase === base.id ? (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="primary"
                                      data-testid={`knowledge-base-delete-confirm-${base.id}`}
                                      disabled={readOnly || busy}
                                      onClick={() => {
                                        void confirmDeleteBase(base);
                                      }}
                                    >
                                      {t("panel.knowledge.bases.deleteConfirm")}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      data-testid={`knowledge-base-delete-cancel-${base.id}`}
                                      onClick={() => setPendingDeleteBase(null)}
                                    >
                                      {t("panel.knowledge.cancel")}
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    data-testid={`knowledge-base-delete-${base.id}`}
                                    disabled={readOnly || busy}
                                    onClick={() => {
                                      setPendingDeleteBase(base.id);
                                      setPendingDeleteDoc(null);
                                    }}
                                  >
                                    {t("panel.knowledge.delete")}
                                  </Button>
                                )}
                              </div>
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>

            {/* 右列：选中库的文档 + 分块 + 导入 */}
            <div className={css.col}>
              {selectedBase === null ? (
                <div className={css.emptyBox} data-testid="knowledge-bases-select-hint">
                  {t("panel.knowledge.bases.selectHint")}
                </div>
              ) : (
                <>
                  <div
                    className={css.card}
                    data-testid="knowledge-detail"
                    data-kb={selectedBase.id}
                  >
                    <div className={css.sectionHeader}>
                      <h3 className={css.cardTitle} data-testid="knowledge-detail-name">
                        {selectedBase.name}
                      </h3>
                      <div className={css.toolbar}>
                        <span className={css.count} data-testid="knowledge-docs-count">
                          {t("panel.knowledge.docs.count", { n: docs.length })}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<RefreshCw size={14} />}
                          data-testid="knowledge-docs-refresh"
                          onClick={reloadDocs}
                        >
                          {t("panel.knowledge.refresh")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid="knowledge-reembed"
                          disabled={readOnly || busy}
                          onClick={() => {
                            void runReembed();
                          }}
                        >
                          {t("panel.knowledge.reembed.button")}
                        </Button>
                      </div>
                    </div>

                    {docsStatus === "loading" || docsStatus === "idle" ? (
                      <LoadingState
                        label={t("panel.knowledge.loading")}
                        testId="knowledge-docs-loading"
                      />
                    ) : docsStatus === "error" ? (
                      <ErrorState
                        title={t("panel.knowledge.loadFailed")}
                        code={docsError?.code ?? ""}
                        message={docsError?.message ?? ""}
                        testId="knowledge-docs-error"
                        actions={
                          <Button size="sm" variant="outline" onClick={reloadDocs}>
                            {t("panel.knowledge.retry")}
                          </Button>
                        }
                      />
                    ) : docs.length === 0 ? (
                      <div className={css.emptyBox} data-testid="knowledge-docs-empty">
                        <strong>{t("panel.knowledge.docs.empty.title")}</strong>
                        <span>{t("panel.knowledge.docs.empty.desc")}</span>
                      </div>
                    ) : (
                      <ul className={css.list} data-testid="knowledge-docs-list">
                        {docs.map((doc) => {
                          const embedded =
                            doc.chunkCount > 0 && doc.embeddedChunks >= doc.chunkCount;
                          const confirming = pendingDeleteDoc === doc.filename;
                          return (
                            <li
                              key={doc.id}
                              className={css.row}
                              data-testid={`knowledge-doc-${doc.filename}`}
                            >
                              <div className={css.rowMain}>
                                <div className={css.rowTitleLine}>
                                  <span className={css.rowTitle}>
                                    {doc.filename !== ""
                                      ? doc.filename
                                      : t("panel.knowledge.docs.unnamed")}
                                  </span>
                                  <Tag tone="neutral">
                                    {t(
                                      `panel.knowledge.docs.source.${logic.sourceKey(doc.source)}`
                                    )}
                                  </Tag>
                                  <Tag tone={embedded ? "success" : "warning"}>
                                    {embedded
                                      ? t("panel.knowledge.docs.embedded")
                                      : t("panel.knowledge.docs.notEmbedded")}
                                  </Tag>
                                </div>
                                <span
                                  className={css.rowSub}
                                  data-testid={`knowledge-doc-meta-${doc.filename}`}
                                >
                                  {t("panel.knowledge.docs.col.chunks")} {doc.chunkCount} ·{" "}
                                  {t("panel.knowledge.docs.col.chars")} {doc.contentChars} ·{" "}
                                  {logic.formatBytes(doc.bytes)}
                                </span>
                              </div>
                              <div className={css.rowActions}>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  data-testid={`knowledge-doc-chunks-${doc.filename}`}
                                  onClick={() => setChunksFor(doc)}
                                >
                                  {t("panel.knowledge.docs.chunksDetail")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  data-testid={`knowledge-doc-reindex-${doc.filename}`}
                                  disabled={readOnly || busy || reindexing !== null}
                                  onClick={() => {
                                    void reindexDoc(doc);
                                  }}
                                >
                                  {reindexing === doc.filename
                                    ? t("panel.knowledge.docs.reindexing")
                                    : t("panel.knowledge.docs.reindex")}
                                </Button>
                                {confirming ? (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="primary"
                                      data-testid={`knowledge-doc-delete-confirm-${doc.filename}`}
                                      disabled={readOnly || busy}
                                      onClick={() => {
                                        void confirmDeleteDoc(doc);
                                      }}
                                    >
                                      {t("panel.knowledge.docs.deleteConfirm")}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      data-testid={`knowledge-doc-delete-cancel-${doc.filename}`}
                                      onClick={() => setPendingDeleteDoc(null)}
                                    >
                                      {t("panel.knowledge.cancel")}
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    data-testid={`knowledge-doc-delete-${doc.filename}`}
                                    disabled={readOnly || busy}
                                    onClick={() => {
                                      setPendingDeleteDoc(doc.filename);
                                      setPendingDeleteBase(null);
                                    }}
                                  >
                                    {t("panel.knowledge.delete")}
                                  </Button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  {chunksFor !== null ? (
                    <div className={css.card} data-testid="knowledge-chunks-panel">
                      <div className={css.sectionHeader}>
                        <h3 className={css.cardTitle}>
                          {t("panel.knowledge.docs.chunksTitle", { name: chunksFor.filename })}
                        </h3>
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid="knowledge-chunks-close"
                          onClick={() => setChunksFor(null)}
                        >
                          {t("panel.knowledge.cancel")}
                        </Button>
                      </div>
                      {chunksStatus === "loading" ? (
                        <LoadingState
                          label={t("panel.knowledge.docs.chunksLoading")}
                          testId="knowledge-chunks-loading"
                        />
                      ) : chunksStatus === "error" ? (
                        <ErrorState
                          title={t("panel.knowledge.loadFailed")}
                          code={chunksError?.code ?? ""}
                          message={chunksError?.message ?? ""}
                          testId="knowledge-chunks-error"
                        />
                      ) : chunks.length === 0 ? (
                        <p className={css.hint} data-testid="knowledge-chunks-empty">
                          {t("panel.knowledge.docs.chunksEmpty")}
                        </p>
                      ) : (
                        <ul className={css.list} data-testid="knowledge-chunks-list">
                          {chunks.map((chunk) => (
                            <li
                              key={chunk.id}
                              className={css.chunk}
                              data-testid={`knowledge-chunk-${chunk.chunkIndex}`}
                            >
                              <div className={css.chunkHead}>
                                <span
                                  className={css.chunkMeta}
                                  data-testid={`knowledge-chunk-meta-${chunk.chunkIndex}`}
                                >
                                  {t("panel.knowledge.docs.chunkMeta", {
                                    index: chunk.chunkIndex,
                                    chars: chunk.content.length,
                                    provider: chunk.embeddingProvider ?? "—",
                                  })}
                                  {chunk.embeddingDim !== null ? ` · ${chunk.embeddingDim}d` : ""}
                                </span>
                                <Tag tone={chunk.hasEmbedding ? "success" : "warning"}>
                                  {chunk.hasEmbedding
                                    ? t("panel.knowledge.docs.embedded")
                                    : t("panel.knowledge.docs.notEmbedded")}
                                </Tag>
                              </div>
                              <p className={css.chunkContent}>{chunk.content}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : null}

                  <div className={css.card} data-testid="knowledge-import-card">
                    <div className={css.sectionHeader}>
                      <h3 className={css.cardTitle}>{t("panel.knowledge.import.title")}</h3>
                      <div className={css.toolbar}>
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<Upload size={14} />}
                          data-testid="knowledge-import-pick"
                          disabled={readOnly || indexing}
                          onClick={() => {
                            void pickFile();
                          }}
                        >
                          {t("panel.knowledge.import.pick")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid="knowledge-import-paste-toggle"
                          disabled={readOnly}
                          onClick={() => setPasteOpen((open) => !open)}
                        >
                          {t("panel.knowledge.import.paste")}
                        </Button>
                      </div>
                    </div>
                    <p className={css.hint} data-testid="knowledge-import-hint">
                      {t("panel.knowledge.import.pickHint")}
                    </p>
                    <p className={css.hint} data-testid="knowledge-import-formats">
                      {t("panel.knowledge.import.formatsHint")}
                    </p>
                    <div className={css.formGrid}>
                      <div className={css.field}>
                        <label className={css.label} htmlFor="knowledge-chunk-size">
                          {t("panel.knowledge.import.chunkSize")}
                        </label>
                        <Input
                          id="knowledge-chunk-size"
                          data-testid="knowledge-import-chunk-size"
                          inputMode="numeric"
                          value={chunkSize}
                          onChange={(event) => setChunkSize(event.target.value)}
                        />
                      </div>
                      <div className={css.field}>
                        <label className={css.label} htmlFor="knowledge-overlap">
                          {t("panel.knowledge.import.overlap")}
                        </label>
                        <Input
                          id="knowledge-overlap"
                          data-testid="knowledge-import-overlap"
                          inputMode="numeric"
                          value={overlap}
                          onChange={(event) => setOverlap(event.target.value)}
                        />
                      </div>
                      <div className={css.field}>
                        <label className={css.label} htmlFor="knowledge-provider">
                          {t("panel.knowledge.import.provider")}
                        </label>
                        <select
                          id="knowledge-provider"
                          className={css.select}
                          data-testid="knowledge-import-provider"
                          value={provider}
                          onChange={(event) =>
                            setProvider(logic.normalizeProvider(event.target.value))
                          }
                        >
                          <option value="keyword">
                            {t("panel.knowledge.import.providerKeyword")}
                          </option>
                          <option value="openai">
                            {t("panel.knowledge.import.providerOpenai")}
                          </option>
                        </select>
                      </div>
                      {provider === "openai" ? (
                        <>
                          <div className={css.field}>
                            <label className={css.label} htmlFor="knowledge-embed-base-url">
                              {t("panel.knowledge.import.embedBaseUrl")}
                            </label>
                            <Input
                              id="knowledge-embed-base-url"
                              data-testid="knowledge-import-embed-base-url"
                              value={embedBaseUrl}
                              placeholder="https://api.openai.com/v1"
                              onChange={(event) => setEmbedBaseUrl(event.target.value)}
                            />
                          </div>
                          <div className={css.field}>
                            <label className={css.label} htmlFor="knowledge-embed-model">
                              {t("panel.knowledge.import.embedModel")}
                            </label>
                            <Input
                              id="knowledge-embed-model"
                              data-testid="knowledge-import-embed-model"
                              value={embedModel}
                              placeholder="text-embedding-3-small"
                              onChange={(event) => setEmbedModel(event.target.value)}
                            />
                          </div>
                          <div className={css.field}>
                            <label className={css.label} htmlFor="knowledge-embed-cred">
                              {t("panel.knowledge.import.embedCredentialRef")}
                            </label>
                            <Input
                              id="knowledge-embed-cred"
                              data-testid="knowledge-import-embed-cred"
                              value={embedCred}
                              placeholder="MYCHAT_MODEL_OPENAI"
                              onChange={(event) => setEmbedCred(event.target.value)}
                            />
                          </div>
                        </>
                      ) : null}
                    </div>

                    {pasteOpen ? (
                      <form
                        className={css.formGrid}
                        data-testid="knowledge-import-paste-form"
                        onSubmit={(event) => {
                          void submitPaste(event);
                        }}
                      >
                        <div className={`${css.field} ${css.fieldWide}`}>
                          <label className={css.label} htmlFor="knowledge-import-name">
                            {t("panel.knowledge.import.filename")}
                          </label>
                          <Input
                            id="knowledge-import-name"
                            data-testid="knowledge-import-name"
                            value={pasteName}
                            placeholder={t("panel.knowledge.import.filenamePlaceholder")}
                            onChange={(event) => setPasteName(event.target.value)}
                          />
                        </div>
                        <div className={`${css.field} ${css.fieldWide}`}>
                          <label className={css.label} htmlFor="knowledge-import-content">
                            {t("panel.knowledge.import.content")}
                          </label>
                          <textarea
                            id="knowledge-import-content"
                            className={css.textarea}
                            data-testid="knowledge-import-content"
                            value={pasteContent}
                            placeholder={t("panel.knowledge.import.contentPlaceholder")}
                            onChange={(event) => setPasteContent(event.target.value)}
                          />
                        </div>
                        <div className={`${css.field} ${css.fieldWide}`}>
                          <div className={css.formActions}>
                            <Button
                              size="sm"
                              variant="primary"
                              type="submit"
                              data-testid="knowledge-import-submit"
                              disabled={indexing || readOnly}
                            >
                              {indexing
                                ? t("panel.knowledge.import.indexing")
                                : t("panel.knowledge.import.index")}
                            </Button>
                          </div>
                        </div>
                      </form>
                    ) : null}

                    {importError !== null ? (
                      <p
                        className={css.formError}
                        data-testid="knowledge-import-error"
                        role="alert"
                      >
                        {importError}
                      </p>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

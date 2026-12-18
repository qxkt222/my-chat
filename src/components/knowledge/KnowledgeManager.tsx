import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import {
  Plus,
  Folder,
  FileText,
  Trash2,
  Save,
  Search,
  Upload,
  BadgeCheck,
  Sparkles,
  Undo2,
  Library,
  ChevronDown,
} from "lucide-react";
import { useKnowledgeStore, knowledgeStoredName } from "@/stores/useKnowledgeStore";
import { useT } from "@/lib/i18n";
import {
  ragSearch,
  ragIndexDocument,
  ragIndexWithOpenai,
  ragDeleteKb,
  pickFile,
  extractDocumentText,
  logDiag,
  type RagResult,
} from "@/lib/tauri";
import { ocrImage } from "@/lib/ocr";
import { showToast } from "@/components/ui/Toast";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { SearchInput } from "@/components/ui/SearchInput";
import { ListRow } from "@/components/ui/ListRow";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";

const DOC_EXT = ["pdf", "docx", "txt", "md"];
const IMG_EXT = ["png", "jpg", "jpeg", "webp", "bmp"];
/** 分批渲染的步长：文件多时先出 20 条，滚到底再追加，避免一次挂几千个节点 */
const FILE_PAGE = 20;

/**
 * T-068：检索分数的展示文案。
 *
 * 后端已把三种模式归一到 0..=1；这里再标注分数来源，避免用户把
 * BM25 相对分 / cosine / RRF 融合分当成同一种「相关度」。
 */
export function formatRagScore(score: number, scoreKind?: string): string {
  const safe = Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0;
  const percent = Math.round(safe * 100);
  if (scoreKind === "rrf") return `relevance ${percent}% (RRF fusion)`;
  if (scoreKind === "bm25") return `relevance ${percent}% (BM25)`;
  if (scoreKind === "cosine") return `relevance ${percent}% (vector)`;
  return `relevance ${percent}%`;
}

/** 在命中片段里高亮检索词（大小写不敏感；空查询原样返回） */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: { hit: boolean; text: string }[] = [];
  let from = 0;
  let at = lower.indexOf(needle);
  while (at >= 0) {
    if (at > from) parts.push({ hit: false, text: text.slice(from, at) });
    parts.push({ hit: true, text: text.slice(at, at + q.length) });
    from = at + q.length;
    at = lower.indexOf(needle, from);
  }
  if (from < text.length) parts.push({ hit: false, text: text.slice(from) });
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-[var(--radius-xs)] bg-warning-bg px-0.5 text-warning">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </>
  );
}

/**
 * 知识库面板：左列知识库，右列文件与检索测试。
 *
 * 文件列表分批渲染；删除知识库/文件都会先 askConfirm —— 后端删除不可恢复。
 */
export function KnowledgeManager() {
  const t = useT();
  const kb = useKnowledgeStore();
  const [newBase, setNewBase] = useState("");
  const [newFile, setNewFile] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [indexing, setIndexing] = useState(false);
  const [indexed, setIndexed] = useState<Record<string, number>>({});
  const [baseSearch, setBaseSearch] = useState("");
  const [fileSearch, setFileSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(FILE_PAGE);
  const [error, setError] = useState<string | null>(null);
  // Retrieval test panel
  const [testQuery, setTestQuery] = useState("");
  const [testResults, setTestResults] = useState<RagResult[] | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  // 进入面板/切换知识库时拉一次文件；store 的 setActive 也会拉，这里兜底应对
  // 「重启后直接停在知识库面板」的场景。
  const activeBaseId = kb.activeBaseId;
  const loadFiles = kb.loadFiles;
  useEffect(() => {
    if (activeBaseId) void loadFiles(activeBaseId);
  }, [activeBaseId, loadFiles]);

  const activeBase = kb.bases.find((b) => b.id === kb.activeBaseId) ?? null;
  const filteredBases = useMemo(() => {
    const q = baseSearch.trim().toLowerCase();
    if (!q) return kb.bases;
    return kb.bases.filter(
      (b) => b.name.toLowerCase().includes(q) || b.description.toLowerCase().includes(q)
    );
  }, [kb.bases, baseSearch]);

  const filteredFiles = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    if (!q) return kb.files;
    return kb.files.filter((f) => f.name.toLowerCase().includes(q));
  }, [kb.files, fileSearch]);
  const visibleFiles = filteredFiles.slice(0, visibleCount);
  const remaining = Math.max(0, filteredFiles.length - visibleFiles.length);

  const createBase = async () => {
    if (!newBase.trim()) return;
    try {
      const base = await kb.createBase(newBase.trim(), "");
      setNewBase("");
      kb.setActive(base.id);
    } catch (e) {
      setError(`新建知识库失败：${String(e)}`);
    }
  };
  const selectBase = (id: string) => {
    kb.setActive(id);
    kb.loadFiles(id);
    setEditing(null);
    setVisibleCount(FILE_PAGE);
    setTestResults(null);
    setError(null);
  };

  const indexFile = async (name: string) => {
    const f = kb.files.find((x) => x.name === name);
    if (!f || !kb.activeBaseId) return;
    setIndexing(true);
    try {
      const count = await ragIndexDocument(kb.activeBaseId, name, f.content);
      setIndexed((s) => ({ ...s, [name]: count }));
    } catch (e) {
      setError(`索引文件失败：${String(e)}`);
    }
    setIndexing(false);
  };

  const createFile = async () => {
    if (!kb.activeBaseId || !newFile.trim()) return;
    const name = newFile.trim();
    await kb.saveFile(kb.activeBaseId, name, "");
    setNewFile("");
    await kb.loadFiles(kb.activeBaseId);
    await indexFile(name);
  };

  // 导入真实文档：原生文件选择 → 文本提取（pdf/docx）或 OCR（图片）→ 存库并索引
  const importDocument = async () => {
    if (!kb.activeBaseId) {
      showToast("info", t("kb.needSelect"));
      return;
    }
    const path = await pickFile("文档/图片", [...DOC_EXT, ...IMG_EXT]);
    if (!path) return;
    const name = path.split(/[\\/]/).pop() ?? "imported";
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    setIndexing(true);
    try {
      let text = "";
      try {
        text = await extractDocumentText(path);
      } catch (e) {
        // 文本提取失败且是图片 → 尝试 OCR；否则报错
        if (IMG_EXT.includes(ext)) {
          text = await ocrImage(path);
        } else {
          setIndexing(false);
          setError(`${t("kb.importFail")}${String(e)}`);
          return;
        }
      }
      if (!text.trim()) {
        setIndexing(false);
        showToast("error", t("kb.noText"));
        return;
      }
      // T-017：非文本文件把提取出的文本存成 `<原名>.txt` 并索引这个 txt，
      // 列表（只读文本文件）才能看到/编辑/删除/重建它。不再保留原文件名。
      const storedName = knowledgeStoredName(name);
      await kb.saveFile(kb.activeBaseId, storedName, text);
      await kb.loadFiles(kb.activeBaseId);
      const count = await ragIndexDocument(kb.activeBaseId, storedName, text);
      setIndexed((s) => ({ ...s, [storedName]: count }));
      showToast("success", t("kb.imported", { name: storedName, count }));
    } catch (e) {
      setError(`${t("kb.importFail")}${String(e)}`);
    }
    setIndexing(false);
  };

  const editFile = (name: string) => {
    const f = kb.files.find((x) => x.name === name);
    if (f) {
      setEditing(name);
      setContent(f.content);
    }
  };

  const saveEdit = async () => {
    if (!kb.activeBaseId || !editing) return;
    await kb.saveFile(kb.activeBaseId, editing, content);
    const name = editing;
    setEditing(null);
    await kb.loadFiles(kb.activeBaseId);
    await indexFile(name);
  };

  const deleteBase = async (id: string, name: string) => {
    if (!(await askConfirm(`确定删除知识库「${name}」？其中的文件与索引会一并删除。`))) return;
    try {
      await kb.removeBase(id);
      await ragDeleteKb(id);
      if (kb.activeBaseId === id) setEditing(null);
      showToast("success", `已删除知识库「${name}」`);
    } catch (e) {
      // 删除失败却把界面刷新成「已删除」= 骗用户。这里给可见反馈 + 留痕。
      showToast("error", `删除知识库失败：${String(e)}`);
      logDiag(`ragDeleteKb failed: ${String(e)} kb=${id}`);
    }
  };

  const deleteFile = async (bid: string, name: string) => {
    if (!(await askConfirm(`确定删除文件「${name}」？索引也会一并清除。`))) return;
    try {
      // T-016：store.deleteFile 先删 sled chunks 再删磁盘文件；
      // 失败时必须给可见反馈并保留列表项，不能假装已删除。
      await kb.deleteFile(bid, name);
      await kb.loadFiles(bid);
    } catch (e) {
      showToast("error", `删除文件失败：${String(e)}`);
      logDiag(`rag_delete_document failed: ${String(e)} kb=${bid} file=${name}`);
    }
  };

  const runTest = async () => {
    if (!kb.activeBaseId || !testQuery.trim() || testing) return;
    setTesting(true);
    setTestError(null);
    try {
      // 结构化检索:返回候选片段数组(来源卡可查原文)
      const results = await ragSearch(testQuery, { kbId: kb.activeBaseId, topK: 3 });
      setTestResults(results);
    } catch (e) {
      setTestResults(null);
      setTestError(String(e));
    }
    setTesting(false);
  };

  // OpenAI 嵌入重建索引:把当前库全部文件用 OpenAI 嵌入重新索引(接线闲置的
  // rag_index_with_openai;本地 keyword 嵌入检索不到的语义可借此提升)
  const reindexWithOpenai = async () => {
    if (!kb.activeBaseId || indexing) return;
    if (!(await askConfirm("用 OpenAI 嵌入重建当前知识库索引?会覆盖本地嵌入,需消耗 API 额度。")))
      return;
    const settings = useSettingsStore.getState();
    const model = settings.models.find((m) => m.name === settings.activeModel);
    if (!model) {
      showToast("error", "请先在设置 → 模型 中激活一个模型(用于提供嵌入 API Key)");
      return;
    }
    setIndexing(true);
    const bid = kb.activeBaseId;
    let ok = 0;
    try {
      for (const f of kb.files) {
        try {
          await ragIndexWithOpenai(bid, f.name, f.content, model.api_key);
          ok++;
        } catch {
          /* 单文件失败跳过 */
        }
      }
      if (ok > 0) showToast("success", `已用 OpenAI 嵌入重建 ${ok} 个文件`);
      else showToast("error", "重建失败:请检查模型 API Key 与网络");
    } finally {
      setIndexing(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-sp-3 md:flex-row">
        <aside className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface md:w-64">
          <div className="shrink-0 space-y-sp-2 border-b border-line p-sp-2">
            <div className="flex items-center gap-sp-1">
              <Library className="h-3.5 w-3.5 text-blue-500" />
              <span className="text-fs-12 font-semibold text-ink">{t("kb.title")}</span>
            </div>
            <div className="flex gap-sp-1">
              <Input
                value={newBase}
                onChange={(e) => setNewBase(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void createBase();
                }}
                placeholder={t("kb.new")}
                className="h-7 min-w-0 flex-1 text-fs-11"
              />
              <IconButton
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                label="新建知识库"
                onClick={() => void createBase()}
              />
            </div>
            <SearchInput value={baseSearch} onChange={setBaseSearch} placeholder="搜索知识库" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-sp-1">
            {kb.loaded === false && kb.bases.length === 0 ? (
              <LoadingState message="正在加载知识库…" />
            ) : filteredBases.length === 0 ? (
              <EmptyState
                icon={<Folder className="h-6 w-6" />}
                title={kb.bases.length === 0 ? "还没有知识库" : "没有匹配的知识库"}
                description={kb.bases.length === 0 ? "先在上方输入名称新建一个" : "换个关键词试试"}
              />
            ) : (
              filteredBases.map((b) => (
                <ListRow
                  key={b.id}
                  active={kb.activeBaseId === b.id}
                  onClick={() => selectBase(b.id)}
                  leading={<Folder className="h-3.5 w-3.5" />}
                  title={
                    <span className="flex items-center gap-sp-1">
                      {b.name}
                      {b.meta?.verified && (
                        <span title={t("kb.verifiedHint")}>
                          <BadgeCheck className="h-3 w-3 text-success" />
                        </span>
                      )}
                    </span>
                  }
                  meta={b.meta?.source_type || "文档"}
                  className="border border-line"
                  actions={
                    <>
                      <IconButton
                        size="sm"
                        icon={<BadgeCheck className="h-3.5 w-3.5" />}
                        label={t("kb.toggleVerified")}
                        className={clsx(b.meta?.verified && "text-success")}
                        onClick={(e) => {
                          e.stopPropagation();
                          kb.setKbMeta(b.id, {
                            ...b.meta,
                            verified: !b.meta?.verified,
                            source_type: b.meta?.source_type || "文档",
                          });
                        }}
                      />
                      <IconButton
                        size="sm"
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        label={t("memory.delete")}
                        className="hover:text-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteBase(b.id, b.name);
                        }}
                      />
                    </>
                  }
                />
              ))
            )}
          </div>
        </aside>

        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface">
          {!kb.activeBaseId ? (
            <EmptyState
              icon={<Library className="h-6 w-6" />}
              title={t("kb.select")}
              description="选中左侧知识库后可管理文件与检索测试"
            />
          ) : (
            <>
              <div className="shrink-0 space-y-sp-2 border-b border-line p-sp-3">
                <div className="flex flex-wrap items-center gap-sp-2">
                  <h3 className="truncate text-fs-15 font-semibold text-ink">
                    {activeBase?.name ?? kb.activeBaseId}
                  </h3>
                  <Badge>{kb.files.length} 个文件</Badge>
                  <div className="flex-1" />
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Upload className="h-3.5 w-3.5" />}
                    onClick={() => void importDocument()}
                    disabled={indexing}
                  >
                    {indexing ? t("kb.importing") : t("kb.import")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Sparkles className="h-3.5 w-3.5" />}
                    onClick={() => void reindexWithOpenai()}
                    disabled={indexing}
                    title="用 OpenAI 嵌入重建索引(语义检索,需 API Key)"
                  >
                    OpenAI 嵌入
                  </Button>
                </div>
                <div className="flex gap-sp-1">
                  <Input
                    value={newFile}
                    onChange={(e) => setNewFile(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void createFile();
                    }}
                    placeholder="file.txt"
                    className="h-7 min-w-0 flex-1 text-fs-11"
                  />
                  <IconButton
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    label="新建文件"
                    onClick={() => void createFile()}
                  />
                  <SearchInput value={fileSearch} onChange={setFileSearch} placeholder="搜索文件" />
                </div>
                {error && <ErrorState message={error} onRetry={() => setError(null)} />}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-sp-3">
                {filteredFiles.length === 0 ? (
                  <EmptyState
                    icon={<FileText className="h-6 w-6" />}
                    title={kb.files.length === 0 ? "还没有文件" : "没有匹配的文件"}
                    description={
                      kb.files.length === 0 ? "导入文档或新建一个文本文件" : "换个关键词试试"
                    }
                  />
                ) : (
                  <div className="space-y-sp-1">
                    {visibleFiles.map((f) => (
                      <div
                        key={f.name}
                        className="flex items-center gap-sp-2 rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-2 text-fs-12"
                      >
                        <button
                          type="button"
                          onClick={() => editFile(f.name)}
                          className="flex min-w-0 flex-1 items-center gap-sp-1.5 text-left text-ink hover:text-blue-600"
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-ink-mute" />
                          <span className="truncate">{f.name}</span>
                        </button>
                        <span className="shrink-0 text-fs-11 text-ink-mute">
                          {indexed[f.name] != null
                            ? t("kb.chunks", { n: indexed[f.name] ?? 0 })
                            : indexing
                              ? t("kb.indexing")
                              : t("kb.notIndexed")}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void indexFile(f.name)}
                          disabled={indexing}
                        >
                          重建索引
                        </Button>
                        <IconButton
                          size="sm"
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                          label={t("memory.delete")}
                          className="hover:text-danger"
                          onClick={() => {
                            const bid = kb.activeBaseId;
                            if (bid) void deleteFile(bid, f.name);
                          }}
                        />
                      </div>
                    ))}
                    {remaining > 0 && (
                      <div className="pt-sp-2 text-center">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<ChevronDown className="h-3.5 w-3.5" />}
                          onClick={() => setVisibleCount((n) => n + FILE_PAGE)}
                        >
                          加载更多（剩余 {remaining}）
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {editing && (
                  <div className="mt-sp-3 space-y-sp-2 rounded-[var(--radius-md)] border border-line bg-surface-2/40 p-sp-3">
                    <div className="flex items-center justify-between">
                      <span className="text-fs-12 text-ink-dim">
                        {t("kb.editing")}: {editing}
                      </span>
                      <IconButton
                        size="sm"
                        icon={<Undo2 className="h-3.5 w-3.5" />}
                        label="关闭编辑器"
                        onClick={() => setEditing(null)}
                      />
                    </div>
                    <Textarea
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                      rows={8}
                      className="font-mono"
                    />
                    <div className="flex justify-end gap-sp-2">
                      <Button variant="ghost" onClick={() => setEditing(null)}>
                        {t("settings.cancel")}
                      </Button>
                      <Button
                        icon={<Save className="h-3.5 w-3.5" />}
                        onClick={() => void saveEdit()}
                      >
                        {t("settings.save")}
                      </Button>
                    </div>
                  </div>
                )}

                <div className="mt-sp-3 space-y-sp-2 border-t border-line pt-sp-3">
                  <div className="flex items-center gap-sp-1">
                    <Search className="h-3.5 w-3.5 text-blue-500" />
                    <span className="text-fs-12 font-semibold text-ink">
                      {t("kb.retrievalTest")}
                    </span>
                  </div>
                  <div className="flex gap-sp-1">
                    <Input
                      value={testQuery}
                      onChange={(e) => setTestQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void runTest();
                      }}
                      placeholder={t("kb.testPlaceholder")}
                      className="min-w-0 flex-1"
                    />
                    <Button onClick={() => void runTest()} disabled={testing} loading={testing}>
                      {testing ? t("kb.testing") : t("kb.test")}
                    </Button>
                  </div>
                  {testError && <ErrorState message={testError} onRetry={() => void runTest()} />}
                  {testResults && (
                    <div className="space-y-sp-2">
                      {testResults.length === 0 ? (
                        <p className="text-fs-11 text-ink-mute">{t("kb.noHit")}</p>
                      ) : (
                        testResults.map((r, i) => (
                          <div
                            key={r.chunk_id}
                            className="rounded-[var(--radius-md)] border border-line p-sp-2"
                          >
                            <div className="flex flex-wrap items-center gap-sp-2 text-fs-11">
                              <Badge tone="blue">[{i + 1}]</Badge>
                              <span className="truncate font-medium text-ink">{r.file_name}</span>
                              <span className="text-ink-mute">
                                {formatRagScore(r.score, r.score_kind)}
                              </span>
                            </div>
                            <p className="mt-sp-1 whitespace-pre-wrap break-words text-fs-11 leading-lh-body text-ink-dim">
                              <Highlight text={r.content} query={testQuery} />
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

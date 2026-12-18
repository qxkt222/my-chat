import { useMemo, useState } from "react";
import clsx from "clsx";
import { BookOpen, Plus, Trash2, Pencil, Pin, Upload, Copy, Users, Undo2 } from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useT } from "@/lib/i18n";
import { readFile, pickFile } from "@/lib/tauri";
import { parseCharacterJson } from "@/lib/character-card";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Select } from "@/components/ui/Select";
import { SearchInput } from "@/components/ui/SearchInput";
import { Checkbox } from "@/components/ui/Checkbox";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";
import type { CharacterBook, CharacterCard, LoreEntry, Persona } from "@/types";

/** 绑定能力做可选读取：单元测试会给极小的 store 桩，缺字段不能炸。 */
type OptionalBinding = {
  characters?: CharacterCard[];
  saveCharacter?: (card: CharacterCard) => Promise<void>;
};

/**
 * 世界书面板：左侧书列表 + 右侧条目详情/编辑。
 *
 * 条目编辑仍走「字段级合并」：只覆盖表单暴露的字段，keyssecondary / comment /
 * match_whole_words 等导入字段原样保留，禁用条目编辑后仍保持禁用（T-109）。
 */
export function LorebookManager({ onBack }: { onBack?: (() => void) | undefined }) {
  const t = useT();
  const store = useCharacterStore();
  const [activeId, setActiveId] = useState<string>("__main__");
  const [newBookName, setNewBookName] = useState("");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<LoreEntry | null>(null);
  const [key, setKey] = useState("");
  const [content, setContent] = useState("");
  const [constant, setConstant] = useState(false);
  const [order, setOrder] = useState(0);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [probability, setProbability] = useState(100);
  const [recursive, setRecursive] = useState(false);
  const [regexMode, setRegexMode] = useState(false);
  const [position, setPosition] = useState("before_char");
  const [error, setError] = useState<string | null>(null);

  const binding = store as unknown as OptionalBinding;
  const characters = binding.characters ?? [];

  const book: CharacterBook | undefined =
    activeId === "__main__" ? store.globalLorebook : store.lorebooks[activeId];
  const bookEntries: LoreEntry[] = useMemo(() => book?.entries ?? [], [book]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return bookEntries;
    return bookEntries.filter(
      (e) => e.keys.some((k) => k.toLowerCase().includes(q)) || e.content.toLowerCase().includes(q)
    );
  }, [bookEntries, search]);

  const persistBook = async (updated: CharacterBook): Promise<boolean> => {
    try {
      if (activeId === "__main__") await store.saveGlobalLorebook(updated);
      else await store.saveLorebook(activeId, updated);
      return true;
    } catch (e) {
      setError(`保存世界书失败：${String(e)}`);
      return false;
    }
  };

  const openNew = () => {
    setEditing({
      keys: [],
      content: "",
      constant: false,
      insertion_order: bookEntries.length,
      enabled: true,
    });
    setKey("");
    setContent("");
    setConstant(false);
    setOrder(bookEntries.length);
    setCaseSensitive(false);
    setProbability(100);
    setRecursive(false);
    setRegexMode(false);
    setPosition("before_char");
  };
  const openEdit = (e: LoreEntry, i: number) => {
    // 保留原对象做字段级合并：编辑只应覆盖表单里的字段，
    // keyssecondary/comment/match_whole_words/min_activations/selective/
    // sticky/cooldown 等未暴露到界面的字段必须原样带走。
    setEditing({ ...e });
    setKey(e.keys.join(","));
    setContent(e.content);
    setConstant(!!e.constant);
    setOrder(e.insertion_order ?? i);
    setCaseSensitive(!!e.case_sensitive);
    setProbability(e.probability ?? 100);
    setRecursive(!!e.recursive);
    setRegexMode(!!e.regex);
    setPosition(e.position || "before_char");
  };

  const save = async () => {
    if (!editing) return;
    const keys = key
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    // 字段级合并：以打开编辑时的原条目为底，只覆盖编辑器里的字段。
    // 旧实现整对象重建，导入条目丢失 keyssecondary/comment/match_whole_words/
    // min_activations 等字段，并把禁用条目强制 enabled=true。
    const entry: LoreEntry = {
      ...editing,
      keys,
      content,
      constant,
      insertion_order: order,
      enabled: editing.enabled ?? true,
      case_sensitive: caseSensitive,
      probability,
      recursive,
      regex: regexMode,
      position,
    };
    const entries = [...bookEntries];
    if (editing.keys.length > 0 || editing.content) {
      const idx = entries.findIndex(
        (e) =>
          e.content === editing.content &&
          (e.keys.join(",") === editing.keys.join(",") || editing.keys.length === 0)
      );
      if (idx >= 0) entries[idx] = entry;
      else entries.push(entry);
    } else {
      entries.push(entry);
    }
    const updated: CharacterBook = { ...book, name: book?.name || "世界书", entries };
    if (await persistBook(updated)) setEditing(null);
  };

  const remove = async (i: number) => {
    const target = bookEntries[i];
    if (!(await askConfirm(`确定删除条目「${target?.keys.join("、") || "无关键词"}」？`))) return;
    const entries = bookEntries.filter((_, j) => j !== i);
    await persistBook({ ...book, name: book?.name || "世界书", entries });
  };

  const importBook = async () => {
    const path = await pickFile("世界书 JSON", ["json"]);
    if (!path) return;
    try {
      const raw = await readFile(path);
      // 1) 直接是世界书
      const imported = await store.importLorebook(raw);
      if (imported) {
        showToast("success", t("lore.imported", { n: imported.entries.length }));
        return;
      }
      // 2) 可能是角色卡(内嵌 character_book)——自动提取
      const card = parseCharacterJson(raw);
      const embedded = card?.character_book;
      if (embedded && embedded.entries.length > 0) {
        await store.saveLorebook(crypto.randomUUID(), embedded);
        showToast("success", t("lore.importedFromCard", { n: embedded.entries.length }));
        return;
      }
      showToast("error", t("lore.importFail"));
    } catch (e) {
      setError(`${t("lore.importFail")} ${String(e)}`);
      showToast("error", `${t("lore.importFail")} ${String(e)}`);
    }
  };

  const createBook = async () => {
    if (!newBookName.trim()) return;
    const id = crypto.randomUUID();
    try {
      await store.saveLorebook(id, { name: newBookName.trim(), entries: [] });
      setNewBookName("");
      setActiveId(id);
    } catch (e) {
      setError(`新建世界书失败：${String(e)}`);
    }
  };

  const deleteBook = async () => {
    if (activeId === "__main__") {
      showToast("info", t("lore.mainProtected"));
      return;
    }
    const name = store.lorebooks[activeId]?.name || activeId;
    if (!(await askConfirm(`确定删除世界书「${name}」及其全部条目？`))) return;
    try {
      await store.removeLorebook(activeId);
      setActiveId("__main__");
    } catch (e) {
      setError(`删除世界书失败：${String(e)}`);
    }
  };

  const toggleCharacterBind = async (card: CharacterCard) => {
    const saveCharacter = binding.saveCharacter;
    if (!saveCharacter) return;
    const on = card.lorebookIds?.includes(activeId) ?? false;
    const lorebookIds = on
      ? (card.lorebookIds ?? []).filter((id) => id !== activeId)
      : [...(card.lorebookIds ?? []), activeId];
    try {
      await saveCharacter({ ...card, lorebookIds });
    } catch (e) {
      setError(`绑定角色失败：${String(e)}`);
    }
  };

  const persona: Persona | undefined = store.getActivePersona();
  const bookName = book?.name || (activeId === "__main__" ? t("lore.main") : activeId);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-sp-3 flex shrink-0 flex-wrap items-center gap-sp-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索条目关键词或内容"
          className="w-64 max-w-full"
        />
        <div className="flex-1" />
        {onBack && (
          <Button
            variant="ghost"
            size="sm"
            icon={<Undo2 className="h-3.5 w-3.5" />}
            onClick={onBack}
          >
            {t("preset.back")}
          </Button>
        )}
        <Button variant="ghost" icon={<Upload className="h-3.5 w-3.5" />} onClick={importBook}>
          {t("lore.import")}
        </Button>
        <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={openNew}>
          {t("lore.new")}
        </Button>
      </div>
      {error && <ErrorState message={error} onRetry={() => setError(null)} />}

      <div className="flex min-h-0 flex-1 flex-col gap-sp-3 md:flex-row">
        <aside className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface md:w-64">
          <div className="min-h-0 flex-1 overflow-y-auto p-sp-2">
            {store.loaded === false ? (
              <LoadingState message="正在加载世界书…" />
            ) : (
              <>
                <BookRow
                  active={activeId === "__main__"}
                  name={t("lore.main")}
                  count={store.globalLorebook.entries.length}
                  onClick={() => {
                    setActiveId("__main__");
                    setEditing(null);
                  }}
                />
                {Object.entries(store.lorebooks).map(([id, b]) => (
                  <BookRow
                    key={id}
                    active={activeId === id}
                    name={b.name || id}
                    count={b.entries.length}
                    enabled={store.enabledLorebookIds.includes(id)}
                    onClick={() => {
                      setActiveId(id);
                      setEditing(null);
                    }}
                  />
                ))}
                {Object.keys(store.lorebooks).length === 0 && (
                  <p className="px-sp-2 py-sp-3 text-fs-11 text-ink-mute">{t("lore.noBooks")}</p>
                )}
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-sp-1 border-t border-line p-sp-2">
            <Input
              value={newBookName}
              onChange={(e) => setNewBookName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void createBook();
              }}
              placeholder={t("lore.newBook")}
              className="h-7 min-w-0 flex-1 text-fs-11"
            />
            <IconButton
              size="sm"
              icon={<Plus className="h-3.5 w-3.5" />}
              label="新建世界书"
              onClick={() => void createBook()}
            />
          </div>
        </aside>

        <section className="min-h-0 flex-1 overflow-y-auto rounded-[var(--radius-lg)] border border-line bg-surface p-sp-4">
          {!book ? (
            <EmptyState
              icon={<BookOpen className="h-6 w-6" />}
              title={t("lore.empty")}
              description="在左侧新建或导入一本世界书"
            />
          ) : editing ? (
            <div className="space-y-sp-3">
              <div className="flex items-center justify-between gap-sp-2">
                <h3 className="text-fs-15 font-semibold text-ink">条目编辑</h3>
                <IconButton
                  size="sm"
                  icon={<Undo2 className="h-3.5 w-3.5" />}
                  label="关闭编辑器"
                  onClick={() => setEditing(null)}
                />
              </div>
              <div className="flex flex-wrap items-end gap-sp-2">
                <Input
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={t("lore.keys")}
                  className="min-w-[220px] flex-1"
                />
                <Checkbox checked={constant} onChange={setConstant} label={t("lore.constant")} />
                <Input
                  type="number"
                  value={order}
                  onChange={(e) => setOrder(+e.target.value)}
                  title={t("lore.order")}
                  aria-label={t("lore.order")}
                  className="w-20"
                />
              </div>
              <Textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={5}
                placeholder={t("lore.content")}
              />
              <div className="flex flex-wrap items-center gap-sp-3 text-fs-11">
                <Checkbox
                  checked={caseSensitive}
                  onChange={setCaseSensitive}
                  label={t("lore.caseSensitive")}
                />
                <Checkbox checked={recursive} onChange={setRecursive} label={t("lore.recursive")} />
                <Checkbox checked={regexMode} onChange={setRegexMode} label={t("lore.regex")} />
                <label className="flex items-center gap-sp-1 text-ink-dim">
                  {t("lore.probability")}
                  <Input
                    type="number"
                    min="0"
                    max="100"
                    value={probability}
                    onChange={(e) => setProbability(Math.min(100, Math.max(0, +e.target.value)))}
                    className="w-20"
                  />
                  %
                </label>
                <label className="flex items-center gap-sp-1 text-ink-dim">
                  {t("lore.position")}
                  <Select
                    value={position}
                    onChange={setPosition}
                    options={[
                      { value: "before_char", label: t("lore.positionBefore") },
                      { value: "after_char", label: t("lore.positionAfter") },
                    ]}
                    className="w-36"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-sp-2">
                <Button variant="ghost" onClick={() => setEditing(null)}>
                  {t("settings.cancel")}
                </Button>
                <Button
                  onClick={() => void save()}
                  disabled={!content.trim() || (key.trim() === "" && !constant)}
                >
                  {t("settings.save")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-sp-4">
              <div className="flex flex-wrap items-center gap-sp-2">
                <BookOpen className="h-4 w-4 text-blue-500" />
                <h3 className="truncate text-fs-15 font-semibold text-ink">{bookName}</h3>
                <Badge>{bookEntries.length} 条</Badge>
                {activeId !== "__main__" && (
                  <Checkbox
                    checked={store.enabledLorebookIds.includes(activeId)}
                    onChange={() => void store.toggleLorebookEnabled(activeId)}
                    label="启用"
                  />
                )}
                <div className="flex-1" />
                {activeId !== "__main__" && (
                  <Button
                    variant="danger"
                    size="sm"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={() => void deleteBook()}
                  >
                    {t("memory.delete")}
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-sp-3 rounded-[var(--radius-md)] border border-line bg-surface-2/40 px-sp-3 py-sp-2 text-fs-11">
                <label className="flex items-center gap-sp-1 text-ink-dim">
                  {t("lore.scanDepth")}
                  <Input
                    type="number"
                    min="1"
                    max="50"
                    value={book.scan_depth ?? 8}
                    onChange={(e) => {
                      const v = +e.target.value;
                      void persistBook({ ...book, name: book.name || "世界书", scan_depth: v });
                    }}
                    className="w-16"
                  />
                </label>
                <label className="flex items-center gap-sp-1 text-ink-dim">
                  {t("lore.tokenBudget")}
                  <Input
                    type="number"
                    min="100"
                    max="10000"
                    step="100"
                    value={book.token_budget ?? 1500}
                    onChange={(e) => {
                      const v = +e.target.value;
                      void persistBook({ ...book, name: book.name || "世界书", token_budget: v });
                    }}
                    className="w-24"
                  />
                </label>
                <span className="text-ink-mute">{t("lore.budgetHint")}</span>
              </div>

              {persona && Object.keys(store.lorebooks).length > 0 && (
                <div className="flex flex-wrap items-center gap-sp-2 rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-2 text-fs-11">
                  <Copy className="h-3.5 w-3.5 text-blue-500" />
                  <span className="text-ink-dim">{t("lore.personaBind")}:</span>
                  {Object.entries(store.lorebooks).map(([id, b]) => {
                    const on = persona.lorebookIds?.includes(id) ?? false;
                    return (
                      <Checkbox
                        key={id}
                        checked={on}
                        onChange={(next) => {
                          const cur = persona.lorebookIds ?? [];
                          const list = next ? [...cur, id] : cur.filter((x) => x !== id);
                          void store.savePersona({ ...persona, lorebookIds: list });
                        }}
                        label={b.name || id}
                      />
                    );
                  })}
                </div>
              )}

              {characters.length > 0 && activeId !== "__main__" && (
                <div className="flex flex-wrap items-center gap-sp-2 rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-2 text-fs-11">
                  <Users className="h-3.5 w-3.5 text-blue-500" />
                  <span className="text-ink-dim">绑定角色：</span>
                  {characters.map((card) => (
                    <Checkbox
                      key={card.id}
                      checked={card.lorebookIds?.includes(activeId) ?? false}
                      onChange={() => void toggleCharacterBind(card)}
                      label={card.name}
                    />
                  ))}
                </div>
              )}

              <div className="space-y-sp-1">
                {filteredEntries.length === 0 ? (
                  <EmptyState
                    icon={<BookOpen className="h-6 w-6" />}
                    title={bookEntries.length === 0 ? t("lore.empty") : "没有匹配的条目"}
                    description={
                      bookEntries.length === 0
                        ? "点击右上角「新建条目」，对话出现关键词时自动注入"
                        : "换个关键词试试"
                    }
                  />
                ) : (
                  filteredEntries.map((e) => {
                    const index = bookEntries.indexOf(e);
                    return (
                      <div
                        key={`${index}-${e.keys.join(",")}`}
                        className="flex items-start gap-sp-2 rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-sp-1 text-fs-11">
                            {e.constant && <Pin className="h-3 w-3 text-blue-500" />}
                            <span className="font-medium text-ink">{e.keys.join("、") || "—"}</span>
                            <span className="text-ink-mute">#{e.insertion_order ?? index}</span>
                            {e.enabled === false && <Badge tone="neutral">已禁用</Badge>}
                          </div>
                          <p className="truncate text-fs-11 text-ink-mute">{e.content}</p>
                        </div>
                        <IconButton
                          size="sm"
                          icon={<Pencil className="h-3.5 w-3.5" />}
                          label={t("char.edit")}
                          onClick={() => openEdit(e, index)}
                        />
                        <IconButton
                          size="sm"
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                          label={t("memory.delete")}
                          className="hover:text-danger"
                          onClick={() => void remove(index)}
                        />
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function BookRow({
  active,
  name,
  count,
  enabled,
  onClick,
}: {
  active: boolean;
  name: string;
  count: number;
  enabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="lorebook-row"
      className={clsx(
        "mb-sp-1 flex w-full items-center gap-sp-2 rounded-[var(--radius-sm)] border px-sp-2 py-sp-1 text-left text-fs-12 transition-colors",
        active
          ? "border-blue-200 bg-blue-50 text-blue-600"
          : "border-transparent text-ink hover:bg-surface-2"
      )}
    >
      <BookOpen className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {enabled !== undefined && (
        <span
          className={clsx(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            enabled ? "bg-success" : "bg-line-strong"
          )}
          title={enabled ? "已启用" : "未启用"}
        />
      )}
      <span className="shrink-0 text-fs-11 text-ink-mute">{count}</span>
    </button>
  );
}

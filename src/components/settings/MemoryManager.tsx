import { useMemo, useState } from "react";
import clsx from "clsx";
import { Plus, Trash2, Brain, Save, Star, Undo2 } from "lucide-react";
import { useMemoryStore, type Memory } from "@/stores/useMemoryStore";
import { useT } from "@/lib/i18n";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Select } from "@/components/ui/Select";
import { SearchInput } from "@/components/ui/SearchInput";
import { ListRow } from "@/components/ui/ListRow";
import { Badge } from "@/components/ui/Badge";
import { Switch } from "@/components/ui/Switch";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";

/** 白盒记忆管理：结构化、可编辑、可启停、带标签（发送时按标签注入） */
export function MemoryManager() {
  const t = useT();
  const memory = useMemoryStore();
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Memory | null>(null);
  const [creating, setCreating] = useState(false);
  const [content, setContent] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const allTags = useMemo(() => memory.allTags(), [memory]);
  const selected = memory.memories.find((m) => m.id === selectedId) ?? null;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memory.memories.filter((m) => {
      if (tagFilter && !m.tags.includes(tagFilter)) return false;
      if (!q) return true;
      return (
        m.content.toLowerCase().includes(q) || m.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [memory.memories, search, tagFilter]);

  const parseTags = (s: string): string[] =>
    s
      .split(/[,，\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);

  const openNew = () => {
    setEditing(null);
    setCreating(true);
    setSelectedId(null);
    setContent("");
    setTagsText("");
  };

  const closeEditor = () => {
    setEditing(null);
    setCreating(false);
    setContent("");
    setTagsText("");
  };

  const openEdit = (m: Memory) => {
    setEditing(m);
    setCreating(false);
    setSelectedId(m.id);
    setContent(m.content);
    setTagsText(m.tags.join(", "));
  };

  const submit = async () => {
    if (!content.trim()) return;
    const tags = parseTags(tagsText);
    try {
      if (editing) {
        await memory.save({
          ...editing,
          content: content.trim(),
          tags,
          updated_at: new Date().toISOString(),
        });
      } else {
        await memory.create(content.trim(), tags);
      }
      setContent("");
      setTagsText("");
      setEditing(null);
      setCreating(false);
    } catch (e) {
      setError(`保存记忆失败：${String(e)}`);
    }
  };

  const removeMemory = async (m: Memory) => {
    if (!(await askConfirm(`确定删除这条记忆？\n\n${m.content.slice(0, 80)}`))) return;
    try {
      await memory.remove(m.id);
      if (selectedId === m.id) setSelectedId(null);
    } catch (e) {
      setError(`删除记忆失败：${String(e)}`);
    }
  };

  const toggleEnabled = (m: Memory) => {
    void memory.save({ ...m, enabled: !m.enabled });
  };

  let listBody;
  if (memory.loaded === false && memory.memories.length === 0) {
    listBody = <LoadingState message="正在加载记忆…" />;
  } else if (filtered.length === 0) {
    listBody = (
      <EmptyState
        icon={<Brain className="h-6 w-6" />}
        title={memory.memories.length === 0 ? t("memory.empty") : "没有匹配的记忆"}
        description={memory.memories.length === 0 ? "新增一条长期记忆开始" : "换个关键词或标签试试"}
      />
    );
  } else {
    listBody = filtered.map((m) => (
      <ListRow
        key={m.id}
        active={selectedId === m.id}
        onClick={() => {
          setSelectedId(m.id);
          setEditing(null);
        }}
        leading={<Brain className={clsx("h-3.5 w-3.5", m.enabled ? "text-blue-500" : "")} />}
        title={m.content}
        meta={
          <span className="flex flex-wrap items-center gap-sp-1">
            <Badge tone={m.enabled ? "success" : "neutral"}>
              {m.enabled ? t("memory.enabled") : t("memory.disabled")}
            </Badge>
            {m.weight > 1 && <Star className="h-3 w-3 text-warning" />}
            {m.tags.map((tag) => (
              <Badge key={tag}>{tag}</Badge>
            ))}
          </span>
        }
        className="border border-line"
        actions={
          <>
            <IconButton
              size="sm"
              icon={<Save className="h-3.5 w-3.5" />}
              label={t("memory.edit")}
              onClick={(e) => {
                e.stopPropagation();
                openEdit(m);
              }}
            />
            <IconButton
              size="sm"
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label={t("memory.delete")}
              className="hover:text-danger"
              onClick={(e) => {
                e.stopPropagation();
                void removeMemory(m);
              }}
            />
          </>
        }
      />
    ));
  }

  const showEditor = editing !== null || creating;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-sp-3 flex shrink-0 flex-wrap items-center gap-sp-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索记忆内容或标签"
          className="w-56 max-w-full"
        />
        <Select
          value={tagFilter}
          onChange={setTagFilter}
          options={[
            { value: "", label: "全部标签" },
            ...allTags.map((tag) => ({ value: tag, label: tag })),
          ]}
          className="w-40"
        />
        <div className="flex-1" />
        <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={openNew}>
          {t("memory.add")}
        </Button>
      </div>

      {error && <ErrorState message={error} onRetry={() => setError(null)} />}

      <div className="flex min-h-0 flex-1 flex-col gap-sp-3 md:flex-row">
        <aside
          className={clsx(
            "flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface md:w-80",
            (selected || showEditor) && "hidden md:flex"
          )}
        >
          <div className="min-h-0 flex-1 overflow-y-auto">{listBody}</div>
        </aside>

        <section
          className={clsx(
            "flex min-h-0 flex-1 flex-col overflow-y-auto rounded-[var(--radius-lg)] border border-line bg-surface p-sp-4",
            !selected && !showEditor && "hidden md:flex"
          )}
        >
          {showEditor ? (
            <div className="space-y-sp-3">
              <div className="flex items-center justify-between">
                <h3 className="text-fs-15 font-semibold text-ink">
                  {editing ? "编辑记忆" : t("memory.add")}
                </h3>
                <IconButton
                  size="sm"
                  icon={<Undo2 className="h-3.5 w-3.5" />}
                  label="关闭编辑器"
                  onClick={closeEditor}
                />
              </div>
              <Textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={4}
                placeholder={t("memory.contentPlaceholder")}
              />
              <Input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder={t("memory.tagsPlaceholder")}
              />
              <div className="flex justify-end gap-sp-2">
                <Button variant="ghost" onClick={closeEditor}>
                  {t("settings.cancel")}
                </Button>
                <Button
                  icon={
                    editing ? <Save className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />
                  }
                  onClick={() => void submit()}
                  disabled={!content.trim()}
                >
                  {editing ? t("memory.saveEdit") : t("memory.add")}
                </Button>
              </div>
            </div>
          ) : selected ? (
            <div className="space-y-sp-3">
              <div className="md:hidden">
                <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)}>
                  返回列表
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-sp-2">
                <Switch
                  checked={selected.enabled}
                  onChange={() => toggleEnabled(selected)}
                  label={selected.enabled ? t("memory.enabled") : t("memory.disabled")}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Star className="h-3.5 w-3.5" />}
                  onClick={() => void memory.toggleFavorite(selected.id)}
                >
                  {selected.weight > 1 ? "取消收藏" : "收藏"}
                </Button>
                <div className="flex-1" />
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Save className="h-3.5 w-3.5" />}
                  onClick={() => openEdit(selected)}
                >
                  {t("memory.edit")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => void removeMemory(selected)}
                >
                  {t("memory.delete")}
                </Button>
              </div>
              <div className="flex flex-wrap gap-sp-1">
                {selected.tags.length === 0 && (
                  <span className="text-fs-11 text-ink-mute">无标签</span>
                )}
                {selected.tags.map((tag) => (
                  <Badge key={tag} tone="blue">
                    {tag}
                  </Badge>
                ))}
              </div>
              <p className="whitespace-pre-wrap break-words text-fs-13 leading-lh-body text-ink">
                {selected.content}
              </p>
            </div>
          ) : (
            <EmptyState
              icon={<Brain className="h-6 w-6" />}
              title="选择左侧记忆查看详情"
              description="或点击右上角「添加记忆」"
            />
          )}
        </section>
      </div>
    </div>
  );
}

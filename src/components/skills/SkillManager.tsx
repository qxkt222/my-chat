import { useState, useEffect } from "react";
import clsx from "clsx";
import { Plus, Edit3, Trash2, Puzzle, Brain, Sparkles, Undo2 } from "lucide-react";
import { useSkillStore } from "@/stores/useSkillStore";
import { useMemoryStore } from "@/stores/useMemoryStore";
import { useT } from "@/lib/i18n";
import { mcpListServers, mcpListTools } from "@/lib/tauri";
import { useEscapeClose } from "@/hooks/useEscapeClose";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { SearchInput } from "@/components/ui/SearchInput";
import { ListRow } from "@/components/ui/ListRow";
import { Badge } from "@/components/ui/Badge";
import { Checkbox } from "@/components/ui/Checkbox";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";
import type { Skill } from "@/types";

interface EditState extends Partial<Skill> {
  tools: string[];
  memoryTags: string[];
}

/**
 * 安全解析持久化的 JSON 数组字段。
 *
 * 旧写法直接 `JSON.parse(skill.tools_json || "[]").length` —— 存进去的是坏 JSON 时
 * （手改过 sled / 迁移出过岔子）会在**渲染期抛异常，整块技能列表跟着白屏**；
 * 顺带它返回 `any`，把类型闸门也一起废掉了（恢复 no-unsafe-* 后立刻被抓住）。
 */
function parseJsonArray(raw: string | undefined): unknown[] {
  try {
    const v: unknown = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    // 有意吞掉：坏数据降级成「没有」，比让界面崩掉好
    return [];
  }
}

/** 取出数组里的字符串元素；非字符串项直接丢弃（渲染期只认 string）。 */
function parseStringArray(raw: string | undefined): string[] {
  return parseJsonArray(raw).filter((v): v is string => typeof v === "string");
}

/**
 * 字段非空但不是「字符串数组」：坏 JSON / 合法但非数组 / 数组里混了非字符串。
 * 这类数据只能降级成空列表，但必须让用户知道「保存会覆盖原值」。
 */
function isCorruptJsonArray(raw: string | undefined): boolean {
  const text = (raw ?? "").trim();
  if (!text) return false;
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return true;
    const arr: unknown[] = v;
    return arr.some((item) => typeof item !== "string");
  } catch {
    return true;
  }
}

/**
 * 技能面板：左侧列表 + 右侧详情/编辑。
 *
 * 编辑仍沿用「legacy 字段降级为空数组并显式提示」的策略（T-103），
 * 避免坏 JSON 在渲染期把整块界面打白。
 */
export function SkillManager() {
  const t = useT();
  const skills = useSkillStore((s) => s.skills);
  const create = useSkillStore((s) => s.create);
  const remove = useSkillStore((s) => s.remove);
  const save = useSkillStore((s) => s.save);
  const loaded = useSkillStore((s) => s.loaded);
  const memory = useMemoryStore();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  // 打开编辑时发现的坏 JSON 字段提示（降级为空列表，避免渲染期崩溃）
  const [editWarning, setEditWarning] = useState<string | null>(null);
  // Escape 关闭技能编辑弹层
  useEscapeClose(edit ? () => setEdit(null) : undefined);
  // MCP 工具树：服务器名 → 工具名列表
  const [servers, setServers] = useState<{ id: string; name: string }[]>([]);
  const [serverTools, setServerTools] = useState<Record<string, string[]>>({});

  const selected = skills.find((s) => s.id === selectedId) ?? null;
  const filtered = search
    ? skills.filter(
        (s) =>
          s.name.toLowerCase().includes(search.toLowerCase()) ||
          s.description.toLowerCase().includes(search.toLowerCase())
      )
    : skills;

  // 加载 MCP 服务器 + 工具（Agent 绑定用）
  useEffect(() => {
    (async () => {
      try {
        const list = await mcpListServers();
        setServers(list.map((s) => ({ id: s.id, name: s.name })));
        for (const s of list) {
          try {
            const tools = await mcpListTools(s.id);
            setServerTools((p) => ({ ...p, [s.name]: tools.map((tool) => tool.name) }));
          } catch {
            /* 服务器不可用时忽略 */
          }
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const handleSave = async () => {
    if (!edit) return;
    const toolsJson = JSON.stringify(edit.tools || []);
    const memoryTags = JSON.stringify(edit.memoryTags || []);
    try {
      if (edit.id)
        await save({ ...(edit as Skill), tools_json: toolsJson, memory_tags: memoryTags });
      else
        await create({
          name: edit.name || "New",
          description: edit.description || "",
          systemPrompt: edit.systemPrompt || "",
          model: edit.model || "",
          temperature: edit.temperature ?? null,
          category: edit.category || "",
          tags: edit.tags || [],
          tools_json: toolsJson,
          memory_tags: memoryTags,
          lite_enabled: edit.lite_enabled ?? false,
        });
      setEdit(null);
    } catch (e) {
      setError(`保存技能失败：${String(e)}`);
    }
  };

  const openEdit = (skill?: Skill) => {
    if (!skill) {
      setEditWarning(null);
      setSelectedId(null);
      setEdit({
        name: "",
        description: "",
        systemPrompt: "",
        model: "",
        temperature: null,
        category: "",
        tags: [],
        tools: [],
        memoryTags: [],
        lite_enabled: false,
      });
      return;
    }
    // 裸 JSON.parse 会在「合法 JSON 但不是数组」时把对象塞进 EditState，
    // 随后渲染期 `edit.tools.includes` 直接抛错，整块技能界面白屏。
    // 统一走 parseStringArray 降级成 []，坏字段在弹层里明确提示。
    const corrupt = [
      isCorruptJsonArray(skill.tools_json) ? "tools_json" : null,
      isCorruptJsonArray(skill.memory_tags) ? "memory_tags" : null,
    ].filter((f): f is string => f !== null);
    setEditWarning(
      corrupt.length > 0
        ? `技能数据异常（${corrupt.join(" / ")}）：已按空列表载入，保存会以空列表覆盖原值。`
        : null
    );
    setSelectedId(skill.id);
    setEdit({
      ...skill,
      tools: parseStringArray(skill.tools_json),
      memoryTags: parseStringArray(skill.memory_tags),
    });
  };

  const removeSkill = async (skill: Skill) => {
    if (!(await askConfirm(`确定删除技能「${skill.name}」？`))) return;
    try {
      await remove(skill.id);
      if (selectedId === skill.id) setSelectedId(null);
    } catch (e) {
      setError(`删除技能失败：${String(e)}`);
    }
  };

  let listBody;
  if (loaded === false && skills.length === 0) {
    listBody = <LoadingState message="正在加载技能…" />;
  } else if (filtered.length === 0) {
    listBody = (
      <EmptyState
        icon={<Sparkles className="h-6 w-6" />}
        title={skills.length === 0 ? "还没有技能" : "没有匹配的技能"}
        description={skills.length === 0 ? "技能是可复用的系统提示词与能力绑定" : "换个关键词试试"}
      />
    );
  } else {
    listBody = filtered.map((skill) => (
      <ListRow
        key={skill.id}
        active={selectedId === skill.id}
        onClick={() => {
          setSelectedId(skill.id);
          setEdit(null);
        }}
        leading={<Sparkles className="h-3.5 w-3.5" />}
        title={skill.name}
        meta={
          <span className="flex items-center gap-sp-1">
            <span className="truncate">{skill.description || "—"}</span>
            {skill.lite_enabled && <Badge tone="blue">{t("skills.liteBadge")}</Badge>}
          </span>
        }
        className="border border-line"
        actions={
          <>
            <IconButton
              size="sm"
              icon={<Edit3 className="h-3.5 w-3.5" />}
              label={t("skills.edit")}
              onClick={(e) => {
                e.stopPropagation();
                openEdit(skill);
              }}
            />
            <IconButton
              size="sm"
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label={t("memory.delete")}
              className="hover:text-danger"
              onClick={(e) => {
                e.stopPropagation();
                void removeSkill(skill);
              }}
            />
          </>
        }
      />
    ));
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-sp-3 flex shrink-0 flex-wrap items-center gap-sp-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder={t("skills.search")}
          className="w-64 max-w-full"
        />
        <div className="flex-1" />
        <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openEdit()}>
          {t("skills.new")}
        </Button>
      </div>
      {error && <ErrorState message={error} onRetry={() => setError(null)} />}

      <div className="flex min-h-0 flex-1 flex-col gap-sp-3 md:flex-row">
        <aside
          className={clsx(
            "flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface md:w-72",
            (selected || edit) && "hidden md:flex"
          )}
        >
          <div className="min-h-0 flex-1 overflow-y-auto">{listBody}</div>
        </aside>

        <section
          className={clsx(
            "flex min-h-0 flex-1 flex-col overflow-y-auto rounded-[var(--radius-lg)] border border-line bg-surface p-sp-4",
            !selected && !edit && "hidden md:flex"
          )}
        >
          {edit ? (
            <div className="space-y-sp-3">
              <div className="flex items-center justify-between">
                <h3 className="text-fs-15 font-semibold text-ink">
                  {edit.id ? t("skills.edit") : "新建技能"}
                </h3>
                <IconButton
                  size="sm"
                  icon={<Undo2 className="h-3.5 w-3.5" />}
                  label="关闭编辑器"
                  onClick={() => setEdit(null)}
                />
              </div>
              {editWarning && (
                <p className="rounded-[var(--radius-sm)] border border-danger bg-danger-bg px-sp-2 py-sp-1 text-fs-11 text-danger">
                  {editWarning}
                </p>
              )}
              <div className="grid gap-sp-2 sm:grid-cols-2">
                <Input
                  placeholder={t("skills.name")}
                  value={edit.name || ""}
                  onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                />
                <Input
                  placeholder={t("skills.desc")}
                  value={edit.description || ""}
                  onChange={(e) => setEdit({ ...edit, description: e.target.value })}
                />
              </div>
              <Textarea
                placeholder={t("skills.prompt")}
                value={edit.systemPrompt || ""}
                onChange={(e) => setEdit({ ...edit, systemPrompt: e.target.value })}
                rows={8}
              />
              <Input
                placeholder={t("skills.bindModel")}
                value={edit.model || ""}
                onChange={(e) => setEdit({ ...edit, model: e.target.value })}
              />

              {/* 对话模式可用：仅影响「对话」子模式，工作子模式不限制 */}
              <Checkbox
                checked={!!edit.lite_enabled}
                onChange={(checked) => setEdit({ ...edit, lite_enabled: checked })}
                label={
                  <span>
                    <span className="font-medium">{t("skills.liteEnabled")}</span>
                    <span className="block text-fs-11 text-ink-mute">{t("skills.liteHint")}</span>
                  </span>
                }
              />

              {/* Agent 能力：绑定 MCP 工具 */}
              <div className="rounded-[var(--radius-md)] border border-line p-sp-2">
                <div className="mb-sp-1 flex items-center gap-sp-1 text-fs-11 font-medium text-ink-mute">
                  <Puzzle className="h-3 w-3" /> {t("skills.bindTools")}
                </div>
                <div className="max-h-32 space-y-sp-1 overflow-y-auto">
                  {servers.length === 0 && (
                    <p className="text-fs-11 text-ink-mute">{t("skills.noMcp")}</p>
                  )}
                  {servers.map((s) => (
                    <div key={s.id}>
                      <div className="mt-sp-1 text-fs-11 font-medium text-ink-mute">{s.name}</div>
                      {(serverTools[s.name] ?? []).map((tool) => {
                        const key = `${s.name}/${tool}`;
                        const on = (edit.tools || []).includes(key);
                        return (
                          <Checkbox
                            key={tool}
                            checked={on}
                            onChange={(checked) => {
                              const cur = edit.tools || [];
                              setEdit({
                                ...edit,
                                tools: checked ? [...cur, key] : cur.filter((x) => x !== key),
                              });
                            }}
                            label={<span className="text-fs-11">{tool}</span>}
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>

              {/* Agent 记忆：绑定记忆标签 */}
              <div className="rounded-[var(--radius-md)] border border-line p-sp-2">
                <div className="mb-sp-1 flex items-center gap-sp-1 text-fs-11 font-medium text-ink-mute">
                  <Brain className="h-3 w-3" /> {t("skills.bindMemory")}
                </div>
                <div className="flex flex-wrap gap-sp-1">
                  {memory.allTags().length === 0 && (
                    <p className="text-fs-11 text-ink-mute">{t("skills.noMemory")}</p>
                  )}
                  {memory.allTags().map((tag) => {
                    const on = (edit.memoryTags || []).includes(tag);
                    return (
                      <Button
                        key={tag}
                        size="sm"
                        variant={on ? "accent" : "ghost"}
                        onClick={() => {
                          const cur = edit.memoryTags || [];
                          setEdit({
                            ...edit,
                            memoryTags: on ? cur.filter((x) => x !== tag) : [...cur, tag],
                          });
                        }}
                      >
                        {tag}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-sp-2">
                <Button variant="ghost" onClick={() => setEdit(null)}>
                  {t("settings.cancel")}
                </Button>
                <Button onClick={() => void handleSave()}>{t("settings.save")}</Button>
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
                <h3 className="text-fs-15 font-semibold text-ink">{selected.name}</h3>
                {selected.lite_enabled && <Badge tone="blue">{t("skills.liteBadge")}</Badge>}
                {selected.model && <Badge>{selected.model}</Badge>}
                {parseJsonArray(selected.tools_json).length > 0 && (
                  <Badge tone="neutral">
                    {t("skills.toolsCount", { n: parseJsonArray(selected.tools_json).length })}
                  </Badge>
                )}
              </div>
              <p className="whitespace-pre-wrap break-words text-fs-13 leading-lh-body text-ink-dim">
                {selected.description || "—"}
              </p>
              <div className="whitespace-pre-wrap break-words rounded-[var(--radius-md)] border border-line bg-surface-2/40 p-sp-3 font-mono text-fs-11 text-ink">
                {selected.systemPrompt || "—"}
              </div>
              {parseStringArray(selected.memory_tags).length > 0 && (
                <div className="flex flex-wrap items-center gap-sp-1 text-fs-11 text-ink-mute">
                  <Brain className="h-3 w-3" />
                  {parseStringArray(selected.memory_tags).map((tag) => (
                    <Badge key={tag}>{tag}</Badge>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-sp-2">
                <Button icon={<Edit3 className="h-3.5 w-3.5" />} onClick={() => openEdit(selected)}>
                  {t("skills.edit")}
                </Button>
                <Button
                  variant="danger"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => void removeSkill(selected)}
                >
                  {t("memory.delete")}
                </Button>
              </div>
            </div>
          ) : (
            <EmptyState
              icon={<Sparkles className="h-6 w-6" />}
              title="选择左侧技能查看详情"
              description="或点击右上角「新建技能」创建"
            />
          )}
        </section>
      </div>
    </div>
  );
}

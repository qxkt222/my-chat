// components/chat/ConversationList.tsx — chat 面板内的会话列表（240px 可折叠）。
//
// 三段式：置顶（收藏）/ 项目分组 / 普通。
//   · 项目是「会话 → 项目名」的本地映射（见 conv-projects.ts），后端暂无 project 表；
//   · 搜索同时匹配标题与消息正文，命中正文时在行副标题给出片段；
//   · 行操作收进「⋯」菜单：重命名（行内）、置顶、移入项目、归档、删除（确认）。
//
// 分组与过滤是纯函数（groupConversations / filterConversations），单测直接覆盖；
// 组件层只负责交互与渲染。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import clsx from "clsx";
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
} from "lucide-react";
import type { Conversation } from "@/types";
import { useConversationStore } from "@/stores/useConversationStore";
import { logDiag } from "@/lib/tauri";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { ListRow } from "@/components/ui/ListRow";
import { LoadingState } from "@/components/ui/LoadingState";
import { SearchInput } from "@/components/ui/SearchInput";
import { askConfirm, askPrompt } from "@/components/ui/ConfirmDialog";
import { showToast } from "@/components/ui/Toast";
import { assignProject, loadProjectMap, type ProjectMap } from "./conv-projects";

export interface ConversationSection {
  key: string;
  title: string;
  items: Conversation[];
}

const COLLAPSE_KEY = "chat_convlist_collapsed";

function includesQuery(text: string, query: string): boolean {
  return text.toLowerCase().includes(query);
}

/** 搜索：标题或任一消息正文命中。空查询原样返回。 */
export function filterConversations(convs: Conversation[], query: string): Conversation[] {
  const q = query.trim().toLowerCase();
  if (!q) return convs;
  return convs.filter(
    (c) => includesQuery(c.title, q) || c.messages.some((m) => includesQuery(m.content, q))
  );
}

/** 正文命中片段：以命中词为中心截一小段，供行副标题展示。 */
export function matchingSnippet(conv: Conversation, query: string): string | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  const hit = conv.messages.find((m) => includesQuery(m.content, q));
  if (!hit) return undefined;
  const flat = hit.content.replace(/\s+/g, " ");
  const idx = flat.toLowerCase().indexOf(q);
  if (idx < 0) return flat.slice(0, 48);
  const start = Math.max(0, idx - 16);
  const end = Math.min(flat.length, idx + q.length + 28);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/**
 * 三段分组：置顶优先（即便同时属于项目也只在置顶出现，避免一行出现两次），
 * 其余按项目名分组，未归项目的落到普通。空分组不产出。
 */
export function groupConversations(
  convs: Conversation[],
  favoriteIds: readonly string[],
  projectMap: ProjectMap
): ConversationSection[] {
  const pinned: Conversation[] = [];
  const normal: Conversation[] = [];
  const byProject = new Map<string, Conversation[]>();

  for (const conv of convs) {
    if (favoriteIds.includes(conv.id)) {
      pinned.push(conv);
      continue;
    }
    const project = projectMap[conv.id];
    if (project) {
      const list = byProject.get(project) ?? [];
      list.push(conv);
      byProject.set(project, list);
    } else {
      normal.push(conv);
    }
  }

  const sections: ConversationSection[] = [];
  if (pinned.length > 0) sections.push({ key: "pinned", title: "置顶", items: pinned });
  for (const name of [...byProject.keys()].sort((a, b) => a.localeCompare(b, "zh-CN"))) {
    const items = byProject.get(name);
    if (items) sections.push({ key: `project:${name}`, title: name, items });
  }
  if (normal.length > 0) sections.push({ key: "normal", title: "普通", items: normal });
  return sections;
}

function lastMessagePreview(conv: Conversation): string {
  const last = conv.messages[conv.messages.length - 1];
  if (!last) return "暂无消息";
  const flat = last.content.replace(/\s+/g, " ").trim();
  return flat ? flat.slice(0, 42) : "暂无消息";
}

export interface ConversationListProps {
  className?: string;
}

export function ConversationList({ className }: ConversationListProps) {
  const conversations = useConversationStore((s) => s.conversations);
  const activeId = useConversationStore((s) => s.activeId);
  const favorites = useConversationStore((s) => s.favorites);
  const archived = useConversationStore((s) => s.archived);
  const loaded = useConversationStore((s) => s.loaded);
  const create = useConversationStore((s) => s.create);
  const openTab = useConversationStore((s) => s.openTab);
  const rename = useConversationStore((s) => s.rename);
  const remove = useConversationStore((s) => s.remove);
  const toggleFavorite = useConversationStore((s) => s.toggleFavorite);
  const toggleArchive = useConversationStore((s) => s.toggleArchive);

  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState(
    () => typeof localStorage !== "undefined" && localStorage.getItem(COLLAPSE_KEY) === "1"
  );
  const [showArchived, setShowArchived] = useState(false);
  const [projectMap, setProjectMap] = useState<ProjectMap>(() => loadProjectMap());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const skipCommitRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* 存储不可用：仅失去折叠状态记忆 */
    }
  }, [collapsed]);

  // 菜单外点击收起。用 click（不是 pointerdown）：菜单项自身的 onClick
  // 先于 window 的冒泡监听执行，不会被提前卸载。
  useEffect(() => {
    if (!menuId) return;
    const close = () => setMenuId(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menuId]);

  const visible = useMemo(
    () => conversations.filter((c) => archived.includes(c.id) === showArchived),
    [conversations, archived, showArchived]
  );
  const filtered = useMemo(() => filterConversations(visible, query), [visible, query]);
  const sections = useMemo(
    () => groupConversations(filtered, favorites, projectMap),
    [filtered, favorites, projectMap]
  );

  const handleNew = useCallback(() => {
    void (async () => {
      try {
        const conv = await create();
        openTab(conv.id);
      } catch (e: unknown) {
        logDiag(`conversation create failed: ${String(e)}`);
        showToast("error", "新建对话失败，请重试");
      }
    })();
  }, [create, openTab]);

  const startRename = (conv: Conversation) => {
    setMenuId(null);
    setDraft(conv.title);
    setEditingId(conv.id);
  };

  const commitRename = useCallback(
    (conv: Conversation) => {
      if (skipCommitRef.current) {
        skipCommitRef.current = false;
        return;
      }
      if (editingId !== conv.id) return;
      setEditingId(null);
      const next = draft.trim();
      if (!next || next === conv.title) return;
      void rename(conv.id, next).catch((e: unknown) => {
        logDiag(`conversation rename failed: ${String(e)}`);
        showToast("error", "重命名失败，请重试");
      });
    },
    [draft, editingId, rename]
  );

  const handleDelete = (conv: Conversation) => {
    setMenuId(null);
    void (async () => {
      const ok = await askConfirm(`删除对话「${conv.title}」？此操作不可恢复。`);
      if (!ok) return;
      try {
        await remove(conv.id);
        showToast("success", "已删除对话");
      } catch (e: unknown) {
        logDiag(`conversation remove failed: ${String(e)}`);
        showToast("error", `删除对话「${conv.title}」失败`);
      }
    })();
  };

  const handleAssignProject = (conv: Conversation) => {
    setMenuId(null);
    void (async () => {
      const name = await askPrompt("项目名称（留空移出项目）", projectMap[conv.id] ?? "");
      if (name === null) return;
      const next = assignProject(projectMap, conv.id, name);
      setProjectMap(next);
      showToast("success", name.trim() ? `已归入项目「${name.trim()}」` : "已移出项目");
    })();
  };

  if (collapsed) {
    return (
      <aside
        className={clsx(
          "flex w-10 shrink-0 flex-col items-center gap-sp-2 border-r border-line bg-surface py-sp-2",
          className
        )}
        aria-label="会话列表（已收起）"
      >
        <IconButton
          icon={<ChevronRight className="h-4 w-4" />}
          label="展开会话列表"
          size="sm"
          onClick={() => setCollapsed(false)}
        />
        <IconButton
          icon={<Plus className="h-4 w-4" />}
          label="新建对话"
          size="sm"
          onClick={handleNew}
        />
      </aside>
    );
  }

  const emptyNode =
    query.trim() !== "" ? (
      <EmptyState
        icon={<MessageSquare className="h-6 w-6" aria-hidden="true" />}
        title="没有匹配的对话"
        description="换个关键词试试；搜索会同时匹配标题与消息正文。"
      />
    ) : showArchived ? (
      <EmptyState
        icon={<Archive className="h-6 w-6" aria-hidden="true" />}
        title="没有归档的对话"
        description="在会话的「⋯」菜单里归档，列表会移到这里。"
      />
    ) : (
      <EmptyState
        icon={<MessageSquare className="h-6 w-6" aria-hidden="true" />}
        title="还没有对话"
        description="新建一个对话，开始和模型聊天。"
        action={
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={handleNew}>
            新建对话
          </Button>
        }
      />
    );

  return (
    <aside
      className={clsx("flex w-60 shrink-0 flex-col border-r border-line bg-surface", className)}
      aria-label="会话列表"
    >
      <div className="flex items-center gap-sp-1 border-b border-line px-sp-2 py-sp-2">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="搜索对话或正文"
          className="min-w-0 flex-1"
        />
        <IconButton
          icon={<Plus className="h-4 w-4" />}
          label="新建对话（Ctrl+N）"
          size="sm"
          onClick={handleNew}
        />
        <IconButton
          icon={<ChevronLeft className="h-4 w-4" />}
          label="收起会话列表"
          size="sm"
          onClick={() => setCollapsed(true)}
        />
      </div>

      <div className="flex items-center gap-sp-1 px-sp-2 py-sp-1">
        <button
          type="button"
          onClick={() => setShowArchived(false)}
          className={clsx(
            "rounded-[var(--radius-sm)] px-sp-2 py-1 text-fs-11 font-medium transition-colors",
            showArchived ? "text-ink-dim hover:bg-surface-2" : "bg-blue-50 text-blue-600"
          )}
        >
          对话
        </button>
        <button
          type="button"
          onClick={() => setShowArchived(true)}
          className={clsx(
            "rounded-[var(--radius-sm)] px-sp-2 py-1 text-fs-11 font-medium transition-colors",
            showArchived ? "bg-blue-50 text-blue-600" : "text-ink-dim hover:bg-surface-2"
          )}
        >
          已归档 {archived.length > 0 ? `(${archived.length})` : ""}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-sp-1 pb-sp-2">
        {!loaded ? (
          <LoadingState message="加载会话中" />
        ) : filtered.length === 0 ? (
          emptyNode
        ) : (
          sections.map((section) => (
            <section key={section.key} aria-label={section.title}>
              <h3 className="flex items-center justify-between px-sp-2 pb-sp-1 pt-sp-2 text-fs-11 uppercase tracking-wide text-ink-mute">
                <span className="truncate">{section.title}</span>
                <span className="text-fs-11 tabular-nums">{section.items.length}</span>
              </h3>
              {section.items.map((conv) => {
                const isPinned = favorites.includes(conv.id);
                const isEditing = editingId === conv.id;
                const snippet = query.trim()
                  ? (matchingSnippet(conv, query) ?? lastMessagePreview(conv))
                  : lastMessagePreview(conv);
                return (
                  <ListRow
                    key={conv.id}
                    active={activeId === conv.id}
                    onClick={() => openTab(conv.id)}
                    className="group relative mb-0.5 rounded-[var(--radius-sm)] py-sp-1 pr-sp-1"
                    leading={
                      isPinned ? (
                        <Pin className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
                      ) : (
                        <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      )
                    }
                    title={
                      isEditing ? (
                        <input
                          autoFocus
                          value={draft}
                          aria-label="会话标题"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setDraft(e.target.value)}
                          onBlur={() => commitRename(conv)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.currentTarget.blur();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              skipCommitRef.current = true;
                              setEditingId(null);
                            }
                          }}
                          className="w-full rounded-[var(--radius-xs)] border border-blue-500 bg-surface px-sp-1 text-fs-13 text-ink outline-none"
                        />
                      ) : (
                        conv.title
                      )
                    }
                    meta={snippet}
                    actions={
                      <>
                        <IconButton
                          icon={<MoreHorizontal className="h-3.5 w-3.5" />}
                          label="会话操作"
                          size="sm"
                          onClick={() => setMenuId(menuId === conv.id ? null : conv.id)}
                        />
                        {menuId === conv.id && (
                          <div
                            role="menu"
                            aria-label="会话操作"
                            className="absolute right-sp-1 top-full z-20 mt-1 w-36 overflow-hidden rounded-[var(--radius-md)] border border-line bg-surface py-sp-1 shadow-[var(--shadow-pop)]"
                          >
                            <MenuItem
                              icon={<Pencil className="h-3.5 w-3.5" />}
                              onClick={() => startRename(conv)}
                            >
                              重命名
                            </MenuItem>
                            <MenuItem
                              icon={
                                isPinned ? (
                                  <PinOff className="h-3.5 w-3.5" />
                                ) : (
                                  <Pin className="h-3.5 w-3.5" />
                                )
                              }
                              onClick={() => {
                                setMenuId(null);
                                toggleFavorite(conv.id);
                              }}
                            >
                              {isPinned ? "取消置顶" : "置顶"}
                            </MenuItem>
                            <MenuItem
                              icon={<FolderPlus className="h-3.5 w-3.5" />}
                              onClick={() => handleAssignProject(conv)}
                            >
                              移入项目
                            </MenuItem>
                            <MenuItem
                              icon={
                                showArchived ? (
                                  <ArchiveRestore className="h-3.5 w-3.5" />
                                ) : (
                                  <Archive className="h-3.5 w-3.5" />
                                )
                              }
                              onClick={() => {
                                setMenuId(null);
                                toggleArchive(conv.id);
                              }}
                            >
                              {showArchived ? "取消归档" : "归档"}
                            </MenuItem>
                            <MenuItem
                              danger
                              icon={<Trash2 className="h-3.5 w-3.5" />}
                              onClick={() => handleDelete(conv)}
                            >
                              删除
                            </MenuItem>
                          </div>
                        )}
                      </>
                    }
                  />
                );
              })}
            </section>
          ))
        )}
      </div>
    </aside>
  );
}

function MenuItem({
  icon,
  children,
  onClick,
  danger = false,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={clsx(
        "flex w-full items-center gap-sp-2 px-sp-2 py-1 text-left text-fs-12 transition-colors hover:bg-surface-2",
        danger ? "text-danger" : "text-ink"
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
    </button>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  MessageSquare,
  CornerDownLeft,
  Settings,
  Plus,
  Languages,
  Palette,
} from "lucide-react";
import { useConversationStore } from "@/stores/useConversationStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { useNavStore } from "@/router/useNavStore";
import { isPanelAvailableWith } from "@/router/routes";
import { getPlugin, isPluginAvailableWith, listCommands } from "@/plugins/registry";
import { buildPluginHostContext } from "@/plugins/permissions";
import { resolvePluginIcon } from "@/plugins/icons";
import { showToast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n";
import { useEscapeClose } from "@/hooks/useEscapeClose";

interface Props {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
}

interface PaletteItem {
  id: string;
  kind: "conv" | "msg" | "action";
  title: string;
  sub: string;
  icon: React.ReactNode;
  /** 额外搜索关键词（插件命令的 manifest.keywords）。 */
  keywords?: string[] | undefined;
  run: () => void;
}

/** 插件命令图标：resolvePluginIcon 结果渲染为节点（模块级 helper，避免在 render 内建组件）。 */
function renderPluginCommandIcon(name?: string): React.ReactNode {
  const Icon = resolvePluginIcon(name);
  return <Icon aria-hidden="true" className="h-4 w-4" />;
}

/**
 * Ctrl+K 命令面板（规范 5.8）：搜索会话标题 + 消息内容 + 动作命令。
 * 内存索引（load 时已全量拉取消息），无需新后端。
 *
 * 视觉走 tokens.css：去掉写死的 bg-white 与 #2C3E50/#8899A6，
 * 输入框显式设 text-ink，深色主题下不再是白底黑字。
 */
export function CommandPalette({ open, onClose, onOpenSettings }: Props) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const conversations = useConversationStore((s) => s.conversations);
  const openTab = useConversationStore((s) => s.openTab);
  const createConv = useConversationStore((s) => s.create);
  const models = useSettingsStore((s) => s.models);
  const setActiveModel = useSettingsStore((s) => s.setActiveModel);
  const navigate = useNavStore((s) => s.navigate);
  const pluginEnabled = usePluginRuntimeStore((s) => s.enabled);
  const pluginStatus = usePluginRuntimeStore((s) => s.status);

  // 打开时聚焦 + 清空上次搜索(异步更新,避免 effect 内同步 setState 级联渲染)
  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => {
        setQuery("");
        setSel(0);
        inputRef.current?.focus();
      }, 0);
      return () => window.clearTimeout(id);
    }
    // 显式返回：noImplicitReturns 要求所有分支同形（未打开时无可清理资源）
    return undefined;
  }, [open]);

  // 全局 Escape 关闭(焦点不在输入框时也可退出)。T-102:统一走 Escape 层级栈,
  // 只在命令面板是最上层时消费,不连带关闭下层弹窗/触发全局"停止生成"。
  useEscapeClose(open ? onClose : undefined);

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];
    const runtime = { enabled: pluginEnabled, status: pluginStatus };

    // 动作命令
    list.push({
      id: "act-new",
      kind: "action",
      title: t("palette.newChat"),
      sub: "Ctrl+N",
      icon: <Plus className="h-4 w-4" />,
      run: () => {
        createConv();
        onClose();
      },
    });
    // 翻译/绘图面板停用或加载失败时，对应动作从列表过滤掉；可用时直接走 navigate。
    if (isPanelAvailableWith("translate", runtime)) {
      list.push({
        id: "act-translate",
        kind: "action",
        title: t("palette.openTranslate"),
        sub: "",
        icon: <Languages className="h-4 w-4" />,
        run: () => {
          navigate("translate");
          onClose();
        },
      });
    }
    if (isPanelAvailableWith("draw", runtime)) {
      list.push({
        id: "act-draw",
        kind: "action",
        title: t("palette.openDraw"),
        sub: "",
        icon: <Palette className="h-4 w-4" />,
        run: () => {
          navigate("draw");
          onClose();
        },
      });
    }
    list.push({
      id: "act-settings",
      kind: "action",
      title: t("palette.openSettings"),
      sub: "",
      icon: <Settings className="h-4 w-4" />,
      run: () => {
        onOpenSettings();
        onClose();
      },
    });

    // 插件命令（契约 §4.3）：仅收集启用且未失败/待重启的插件贡献
    for (const { pluginId, command } of listCommands()) {
      if (!isPluginAvailableWith(pluginId, runtime)) continue;
      const plugin = getPlugin(pluginId);
      list.push({
        id: `plugin-cmd-${pluginId}.${command.id}`,
        kind: "action",
        title: t(command.title),
        sub: plugin?.manifest.name ?? pluginId,
        keywords: command.keywords,
        icon: renderPluginCommandIcon(plugin?.manifest.icon),
        run: () => {
          try {
            const ctx = plugin
              ? buildPluginHostContext(plugin.manifest, {
                  enforce: (plugin.source ?? "builtin") !== "builtin",
                })
              : {
                  navigate: (panelId: string) => useNavStore.getState().navigate(panelId),
                  notify: (message: string) => showToast("info", message),
                };
            const result = command.run(ctx);
            void Promise.resolve(result).catch((e: unknown) => {
              showToast("error", e instanceof Error ? e.message : String(e));
            });
          } catch (e) {
            showToast("error", e instanceof Error ? e.message : String(e));
          }
          onClose();
        },
      });
    }

    // 模型切换动作
    for (const m of models) {
      list.push({
        id: `model-${m.name}`,
        kind: "action",
        title: t("palette.switchModel", { name: m.name }),
        sub: m.model,
        icon: <MessageSquare className="h-4 w-4" />,
        run: () => {
          setActiveModel(m.name);
          onClose();
        },
      });
    }

    // 会话 + 消息搜索
    for (const c of conversations) {
      const titleMatch = !q || c.title.toLowerCase().includes(q);
      if (titleMatch) {
        list.push({
          id: `conv-${c.id}`,
          kind: "conv",
          title: c.title,
          sub: t("palette.convSub"),
          icon: <MessageSquare className="h-4 w-4" />,
          run: () => {
            openTab(c.id);
            onClose();
          },
        });
      }
      // 消息内容命中（限制条数避免面板爆炸）
      let msgHits = 0;
      for (const m of c.messages) {
        if (msgHits >= 5) break;
        if (q && m.content.toLowerCase().includes(q)) {
          msgHits++;
          list.push({
            id: `msg-${c.id}-${m.id}`,
            kind: "msg",
            title: m.content.slice(0, 60),
            sub: c.title,
            icon: <MessageSquare className="h-4 w-4" />,
            run: () => {
              openTab(c.id);
              onClose();
            },
          });
        }
      }
    }

    // 过滤：非空查询时只留命中项
    const filtered = q
      ? list.filter(
          (it) =>
            it.title.toLowerCase().includes(q) ||
            it.sub.toLowerCase().includes(q) ||
            (it.keywords?.some((keyword) => keyword.toLowerCase().includes(q)) ?? false)
        )
      : list;
    // 动作优先，上限 40
    return filtered.slice(0, 40);
  }, [
    open,
    query,
    openTab,
    createConv,
    models,
    setActiveModel,
    navigate,
    onClose,
    onOpenSettings,
    t,
    conversations,
    pluginEnabled,
    pluginStatus,
  ]);

  if (!open) return null;

  const run = (it: PaletteItem) => it.run();
  const activeItem = items[Math.min(sel, Math.max(0, items.length - 1))];

  return (
    <div
      data-testid="ui-command-palette"
      className="fixed inset-0 z-[100] flex items-start justify-center bg-scrim"
      style={{ paddingTop: "15vh" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[500px] max-w-[90vw] overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface text-ink shadow-[var(--shadow-pop)]">
        {/* 输入行：15px 大字，下缘 1px 分隔线 */}
        <div className="flex items-center gap-sp-2 border-b border-line px-sp-4 py-sp-3">
          <Search className="h-4 w-4 text-ink-mute" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(s + 1, items.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, 0));
              } else if (e.key === "Enter" && activeItem) {
                e.preventDefault();
                run(activeItem);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder={t("palette.placeholder")}
            className="flex-1 bg-transparent text-fs-15 text-ink outline-none placeholder:text-ink-mute"
          />
        </div>
        {/* 结果列表 */}
        <div className="max-h-[50vh] overflow-y-auto py-sp-1">
          {items.length === 0 && (
            <div className="px-sp-4 py-sp-5 text-center text-fs-12 text-ink-mute">
              {t("palette.noResults")}
            </div>
          )}
          {items.map((it, i) => (
            <button
              key={it.id}
              type="button"
              onMouseEnter={() => setSel(i)}
              onClick={() => run(it)}
              className={`flex w-full items-center gap-sp-2 px-sp-4 py-sp-2 text-left text-fs-13 ${
                i === sel ? "bg-surface-2" : ""
              }`}
            >
              <span className="shrink-0 text-ink-dim">{it.icon}</span>
              <span className="flex-1 truncate text-ink">{it.title}</span>
              <span className="max-w-[140px] truncate text-fs-11 text-ink-mute">{it.sub}</span>
              {i === sel && <CornerDownLeft className="h-3.5 w-3.5 text-ink-mute" />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

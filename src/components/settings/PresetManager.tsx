import { useMemo, useState } from "react";
import clsx from "clsx";
import {
  Wrench,
  Plus,
  Trash2,
  Upload,
  Eye,
  X,
  Save,
  Check,
  ChevronUp,
  ChevronDown,
  AlertTriangle,
  Undo2,
} from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import { readFile, pickFile } from "@/lib/tauri";
import { parseLorebook } from "@/lib/lorebook-import";
import { parseCharacterJson } from "@/lib/character-card";
import { looksLikeRegexSuite, parseTavernRegexSuite } from "@/lib/regex-import";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { budgetFor } from "@/lib/context-budget";
import { countTokens } from "@/lib/token-counter";
import {
  charCount,
  enabledCharTotal,
  enabledCount,
  emptyRosterIndex,
  isEntryEnabled,
  splitByGroup,
} from "@/lib/preset-roster";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { SearchInput } from "@/components/ui/SearchInput";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import type { PromptPreset } from "@/types";

/** 提示词预设管理 —— **全局条目名册**（2026-09-25 改造）
 *
 *  与旧版的根本差别：启用单位从「一套预设（角色卡绑一个）」变成「名册里逐条开关」。
 *  开关与顺序都是**全局**的、与角色无关。
 *
 *  保存语义收口：只有「编辑条目」里有显式保存按钮；开关/排序/整包开合都是
 *  即时落盘（即时保存类），不再依赖设置弹窗底部的全局保存。
 */
export function PresetManager({ onBack }: { onBack?: (() => void) | undefined }) {
  const t = useT();
  const store = useCharacterStore();
  const settings = useSettingsStore();
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTemplate, setNewTemplate] = useState("");
  // 查看/编辑条目(点预设展开;自定义可改,内置只读)
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editTemplate, setEditTemplate] = useState("");

  const model = settings.models.find((m) => m.name === settings.activeModel);
  const budget = budgetFor(model, settings.budgetConfig);

  const visiblePresets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return store.presets;
    return store.presets.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.template.toLowerCase().includes(q)
    );
  }, [store.presets, search]);

  const groups = splitByGroup(visiblePresets, store.rosterIndex ?? emptyRosterIndex());
  // 用 token 口径与预算比较（countTokens 与 countTokens 同源）；字数另列供直观参考
  const enabledTokens = store.presets
    .filter(isEntryEnabled)
    .reduce((s, p) => s + countTokens(p.template), 0);
  const overBudget = enabledTokens > budget;

  /** 切换某条是否参与拼装（全局开关，不碰角色卡） */
  const toggle = (p: PromptPreset) => {
    void store.togglePresetEnabled(p.id);
  };

  const openPreset = (p: PromptPreset) => {
    // 同一时刻只保留一个编辑态：新建表单与条目编辑不同时展开，
    // 面板里只有一个显式保存入口。
    setShowNew(false);
    setEditId(p.id);
    setEditName(p.name);
    setEditTemplate(p.template);
  };

  const saveEdit = async () => {
    if (!editId || !editName.trim() || !editTemplate.trim()) return;
    const cur = store.presets.find((p) => p.id === editId);
    if (!cur) return;
    try {
      await store.savePreset({
        ...cur,
        name: editName.trim(),
        template: editTemplate,
        description: cur.description,
      });
      setEditId(null);
      showToast("success", t("preset.saved"));
    } catch (e) {
      setError(`保存预设失败：${String(e)}`);
    }
  };

  const removePreset = async (p: PromptPreset) => {
    if (!(await askConfirm(`确定删除自定义预设「${p.name}」？`))) return;
    try {
      await store.removePreset(p.id);
      if (editId === p.id) setEditId(null);
    } catch (e) {
      setError(`删除预设失败：${String(e)}`);
    }
  };

  const importFromFile = async () => {
    const path = await pickFile("预设 JSON", ["json"]);
    if (!path) return;
    try {
      const raw = await readFile(path);
      const n = await store.importPresets(raw);
      if (n > 0) {
        showToast("success", t("preset.imported", { n }));
        return;
      }
      // 不是预设:自动识别文件类型,避免放错 tab 干瞪眼
      const lore = parseLorebook(raw);
      if (lore) {
        await store.importLorebook(raw);
        showToast("info", t("preset.isLorebook"));
        return;
      }
      // 酒馆「正则脚本套件」：JSON **数组**，每项带 findRegex。
      // 2026-09-25 实测事故：开发者导入这种文件时被回「这是角色卡」——
      // 因为它落到了下面的角色卡分支，而旧解析器对数组取字段会凑出一张空白卡。
      // 现在先认它，并直接导入（正则归「样式」tab 管）。
      if (looksLikeRegexSuite(raw)) {
        const res = parseTavernRegexSuite(raw);
        if (res.rules.length > 0) {
          for (const rule of res.rules) await settings.saveRegexRule(rule);
          showToast(
            "success",
            res.promptCount > 0
              ? t("regex.importedMixed", {
                  n: String(res.rules.length),
                  k: String(res.promptCount),
                })
              : t("regex.imported", { n: String(res.rules.length) })
          );
          return;
        }
        showToast("info", t("preset.isRegex"));
        return;
      }
      const card = parseCharacterJson(raw);
      if (card) {
        showToast("info", t("preset.isCharacter"));
        return;
      }
      showToast("error", t("preset.importFail"));
    } catch (e) {
      setError(`${t("preset.importFail")} ${String(e)}`);
      showToast("error", `${t("preset.importFail")} ${String(e)}`);
    }
  };

  const createCustom = async () => {
    if (!newName.trim() || !newTemplate.trim()) return;
    try {
      await store.savePreset({
        id: `custom-${crypto.randomUUID()}`,
        name: newName.trim(),
        is_preset: false,
        description: "自定义预设",
        template: newTemplate,
        created_at: new Date().toISOString(),
      });
      setShowNew(false);
      setNewName("");
      setNewTemplate("");
      showToast("success", t("preset.saved"));
    } catch (e) {
      setError(`新建预设失败：${String(e)}`);
    }
  };

  return (
    <div className="space-y-sp-4">
      <div className="flex flex-wrap items-center gap-sp-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索预设名称或模板内容"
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
        <Button
          variant="ghost"
          icon={<Plus className="h-3.5 w-3.5" />}
          onClick={() => {
            setEditId(null);
            setShowNew((v) => !v);
          }}
        >
          {t("preset.new")}
        </Button>
        <Button icon={<Upload className="h-3.5 w-3.5" />} onClick={importFromFile}>
          {t("preset.import")}
        </Button>
      </div>
      <p className="text-fs-11 text-ink-mute">{t("preset.importHint")}</p>
      {error && <ErrorState message={error} onRetry={() => setError(null)} />}

      {showNew && (
        <div className="space-y-sp-2 rounded-[var(--radius-md)] border border-line bg-surface-2/40 p-sp-3">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t("preset.name")}
          />
          <Textarea
            value={newTemplate}
            onChange={(e) => setNewTemplate(e.target.value)}
            rows={5}
            placeholder={t("preset.templatePlaceholder")}
          />
          <div className="flex justify-end gap-sp-2">
            <Button variant="ghost" onClick={() => setShowNew(false)}>
              {t("settings.cancel")}
            </Button>
            <Button
              onClick={() => void createCustom()}
              disabled={!newName.trim() || !newTemplate.trim()}
            >
              {t("settings.save")}
            </Button>
          </div>
        </div>
      )}

      {/* 预算条：已启用合计 vs 上下文预算。超了**只标红提醒，不拦发送** */}
      <div
        className={clsx(
          "flex flex-wrap items-center gap-sp-2 rounded-[var(--radius-md)] border px-sp-2 py-sp-1.5 text-fs-11",
          overBudget
            ? "border-danger bg-danger-bg text-danger"
            : "border-line bg-surface-2/40 text-ink-mute"
        )}
      >
        <span>
          {t("preset.enabledSummary", {
            n: String(enabledCount(store.presets)),
            chars: String(enabledCharTotal(store.presets)),
            tokens: String(enabledTokens),
            budget: String(budget),
          })}
        </span>
        {overBudget && (
          <span className="flex items-center gap-sp-1 font-medium">
            <AlertTriangle className="h-3 w-3" /> {t("preset.overBudget")}
          </span>
        )}
      </div>

      {groups.length === 0 ? (
        <EmptyState
          icon={<Wrench className="h-6 w-6" />}
          title={store.presets.length === 0 ? "还没有预设" : "没有匹配的预设"}
          description={
            store.presets.length === 0 ? "导入酒馆预设或新建自定义预设" : "换个关键词试试"
          }
        />
      ) : (
        groups.map((g) => {
          const groupEnabled = g.entries.filter(isEntryEnabled).length;
          return (
            <div
              key={g.key}
              className="overflow-hidden rounded-[var(--radius-md)] border border-line"
            >
              {/* 包头：包名 + 该包启用数 + 整包开/关 */}
              <div className="flex items-center gap-sp-2 bg-surface-2/60 px-sp-2 py-sp-1.5">
                <span className="truncate text-fs-12 font-semibold text-ink">{g.label}</span>
                <span className="whitespace-nowrap text-fs-11 text-ink-mute">
                  {t("preset.groupCount", {
                    on: String(groupEnabled),
                    all: String(g.entries.length),
                  })}
                </span>
                <div className="flex-1" />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    // 整包开/关：只在需要翻转的条目上动手，避免无谓落盘
                    for (const e of g.entries) {
                      if (isEntryEnabled(e) !== (groupEnabled !== g.entries.length)) continue;
                      toggle(e);
                    }
                  }}
                >
                  {groupEnabled === g.entries.length ? t("preset.groupOff") : t("preset.groupOn")}
                </Button>
              </div>

              <div className="divide-y divide-line">
                {g.entries.map((p, idx) => {
                  const on = isEntryEnabled(p);
                  return (
                    <div key={p.id}>
                      <div className="flex items-center gap-sp-2 px-sp-2 py-sp-1.5">
                        {/* 上下移：包内调顺序，决定拼装先后 */}
                        <div className="flex flex-col">
                          <IconButton
                            size="sm"
                            icon={<ChevronUp className="h-3 w-3" />}
                            label={t("preset.moveUp")}
                            onClick={() => void store.movePresetInGroup(p.id, -1)}
                            disabled={idx === 0}
                          />
                          <IconButton
                            size="sm"
                            icon={<ChevronDown className="h-3 w-3" />}
                            label={t("preset.moveDown")}
                            onClick={() => void store.movePresetInGroup(p.id, 1)}
                            disabled={idx === g.entries.length - 1}
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => openPreset(p)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-sp-1 text-fs-12 font-medium text-ink">
                            <span className="truncate">{p.name}</span>
                            {p.is_preset && <Badge tone="neutral">{t("preset.builtinTag")}</Badge>}
                          </div>
                          <p className="truncate text-fs-11 text-ink-mute">
                            {p.description}
                            {" · "}
                            <span className="whitespace-nowrap">
                              {t("preset.charCount", { n: String(charCount(p)) })}
                            </span>
                          </p>
                        </button>

                        {/* 全局开关（可开可关）——不再绑角色卡 */}
                        <Button
                          size="sm"
                          variant={on ? "accent" : "ghost"}
                          icon={on ? <Check className="h-3 w-3" /> : undefined}
                          onClick={() => toggle(p)}
                          title={on ? t("preset.active") : t("preset.activate")}
                        >
                          {on ? t("preset.active") : t("preset.activate")}
                        </Button>
                        <IconButton
                          size="sm"
                          icon={<Eye className="h-3.5 w-3.5" />}
                          label={t("preset.view")}
                          onClick={() => openPreset(p)}
                        />
                        {!p.is_preset && (
                          <IconButton
                            size="sm"
                            icon={<Trash2 className="h-3.5 w-3.5" />}
                            label={t("memory.delete")}
                            className="hover:text-danger"
                            onClick={() => void removePreset(p)}
                          />
                        )}
                      </div>
                      {/* 展开查看/编辑条目(自定义可改,内置只读) */}
                      {editId === p.id && (
                        <div className="space-y-sp-2 border-t border-line px-sp-2 pb-sp-2 pt-sp-2">
                          <Input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            placeholder={t("preset.name")}
                            readOnly={p.is_preset}
                          />
                          <Textarea
                            value={editTemplate}
                            onChange={(e) => setEditTemplate(e.target.value)}
                            rows={8}
                            readOnly={p.is_preset}
                            placeholder={t("preset.templatePlaceholder")}
                            className="font-mono"
                          />
                          <div className="flex justify-end gap-sp-2">
                            {!p.is_preset && (
                              <Button
                                size="sm"
                                icon={<Save className="h-3 w-3" />}
                                onClick={() => void saveEdit()}
                                disabled={!editName.trim() || !editTemplate.trim()}
                              >
                                {t("settings.save")}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<X className="h-3 w-3" />}
                              onClick={() => setEditId(null)}
                            >
                              {t("preset.collapse")}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

import { useMemo, useState } from "react";
import { Wand2, Plus, Trash2, Eye, Upload, Undo2 } from "lucide-react";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import { applyRegexRules, type RegexRule } from "@/lib/regex-format";
import { compileRegex } from "@/lib/regex-cache";
import { looksLikeRegexSuite, parseTavernRegexSuite } from "@/lib/regex-import";
import { readFile, pickFile } from "@/lib/tauri";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { SearchInput } from "@/components/ui/SearchInput";
import { Checkbox } from "@/components/ui/Checkbox";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";

/** AI 回复样式后处理(酒馆 Regex):内置规则 + 自定义,渲染前生效
 *
 *  编辑器底部的「保存」保留原生 button：`RegexManager.edit-preserve.test.tsx`
 *  用 `getByText("保存", { selector: "button" })` 定位，Button 组件会把文字包进
 *  span，定位会失效。语义不变，只换外观。
 */
export function RegexManager({ onBack }: { onBack?: (() => void) | undefined }) {
  const t = useT();
  const s = useSettingsStore();
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    pattern: string;
    replacement: string;
    /** 编辑既有规则时保留原对象,提交时展开,避免丢掉 flags/enabled/placement/depth */
    base?: RegexRule | undefined;
  } | null>(null);
  const [preview, setPreview] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return s.regexRules;
    return s.regexRules.filter(
      (r) => r.name.toLowerCase().includes(q) || r.pattern.toLowerCase().includes(q)
    );
  }, [s.regexRules, search]);

  const importFromFile = async () => {
    const path = await pickFile("正则套件 JSON", ["json"]);
    if (!path) return;
    try {
      const raw = await readFile(path);
      if (!looksLikeRegexSuite(raw)) {
        showToast("error", t("regex.importFail"));
        return;
      }
      const res = parseTavernRegexSuite(raw);
      if (res.rules.length === 0) {
        showToast("error", t("regex.importFail"));
        return;
      }
      for (const rule of res.rules) await s.saveRegexRule(rule);
      showToast(
        "success",
        res.promptCount > 0
          ? t("regex.importedMixed", {
              n: String(res.rules.length),
              k: String(res.promptCount),
            })
          : t("regex.imported", { n: String(res.rules.length) })
      );
    } catch (e) {
      setError(`${t("regex.importFail")} ${String(e)}`);
      showToast("error", `${t("regex.importFail")} ${String(e)}`);
    }
  };

  const startNew = () =>
    setEditing({ id: "", name: "", pattern: "", replacement: "", base: undefined });
  const startEdit = (id: string) => {
    const r = s.regexRules.find((x) => x.id === id);
    if (r)
      setEditing({
        id: r.id,
        name: r.name,
        pattern: r.pattern,
        replacement: r.replacement,
        base: r,
      });
  };

  const save = async () => {
    if (!editing || !editing.pattern.trim()) return;
    // T-099:编辑既有规则必须复制原对象。旧实现固定 enabled:true 且不带 flags,
    // 编辑一条带 i 的**已禁用**规则会把它静默启用并改变大小写匹配行为。
    const rule: RegexRule = editing.base
      ? {
          ...editing.base,
          name: editing.name.trim() || editing.base.name,
          pattern: editing.pattern,
          replacement: editing.replacement,
        }
      : {
          id: editing.id || `user-${crypto.randomUUID()}`,
          name: editing.name.trim() || "自定义规则",
          pattern: editing.pattern,
          replacement: editing.replacement,
          enabled: true,
          flags: "g",
        };
    try {
      await s.saveRegexRule(rule);
      setEditing(null);
    } catch (e) {
      setError(`保存规则失败：${String(e)}`);
    }
  };

  const removeRule = async (r: RegexRule) => {
    if (!(await askConfirm(`确定删除规则「${r.name}」？`))) return;
    try {
      await s.removeRegexRule(r.id);
    } catch (e) {
      setError(`删除规则失败：${String(e)}`);
    }
  };

  return (
    <div className="space-y-sp-3">
      <div className="flex flex-wrap items-center gap-sp-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索规则名或 pattern"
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
        <Button variant="ghost" icon={<Upload className="h-3.5 w-3.5" />} onClick={importFromFile}>
          {t("regex.import")}
        </Button>
        <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={startNew}>
          {t("regex.new")}
        </Button>
      </div>
      <p className="text-fs-11 text-ink-mute">{t("regex.hint")}</p>
      <p className="text-fs-11 text-ink-mute">{t("regex.hint2")}</p>
      {error && <ErrorState message={error} onRetry={() => setError(null)} />}

      {/* 规则列表 */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Wand2 className="h-6 w-6" />}
          title={s.regexRules.length === 0 ? "还没有规则" : "没有匹配的规则"}
          description={s.regexRules.length === 0 ? "新建规则或导入酒馆正则套件" : "换个关键词试试"}
        />
      ) : (
        <div className="space-y-sp-1">
          {filtered.map((r) => (
            <div
              key={r.id}
              className="flex items-center gap-sp-2 rounded-[var(--radius-md)] border border-line bg-surface px-sp-2 py-sp-1.5 text-fs-12"
            >
              <Checkbox checked={r.enabled} onChange={() => void s.toggleRegexRule(r.id)} />
              <span
                className={`font-medium ${r.enabled ? "text-ink" : "text-ink-mute line-through"}`}
              >
                {r.name}
              </span>
              {r.flags && r.flags !== "g" && <Badge tone="neutral">/{r.flags}</Badge>}
              <code className="min-w-0 flex-1 truncate text-fs-11 text-ink-mute">{r.pattern}</code>
              <IconButton
                size="sm"
                icon={<Eye className="h-3.5 w-3.5" />}
                label={t("preset.view")}
                onClick={() => startEdit(r.id)}
              />
              {!r.id.startsWith("regex-") && (
                <IconButton
                  size="sm"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  label={t("memory.delete")}
                  className="hover:text-danger"
                  onClick={() => void removeRule(r)}
                />
              )}
            </div>
          ))}
        </div>
      )}

      {/* 编辑 */}
      {editing && (
        <div className="space-y-sp-2 rounded-[var(--radius-md)] border border-line bg-surface-2/40 p-sp-3">
          <div className="flex flex-wrap gap-sp-2">
            <Input
              value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              placeholder={t("regex.name")}
              className="w-40"
            />
            <Input
              value={editing.pattern}
              onChange={(e) => setEditing({ ...editing, pattern: e.target.value })}
              placeholder={t("regex.pattern")}
              className="min-w-[200px] flex-1 font-mono"
            />
            <Input
              value={editing.replacement}
              onChange={(e) => setEditing({ ...editing, replacement: e.target.value })}
              placeholder={t("regex.replacement")}
              className="w-40 font-mono"
            />
          </div>
          <div className="flex justify-end gap-sp-2">
            <Button variant="ghost" onClick={() => setEditing(null)}>
              {t("settings.cancel")}
            </Button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={!editing.pattern.trim()}
              className="h-8 rounded-[var(--radius-sm)] bg-blue-500 px-sp-3 text-fs-13 font-medium text-on-accent transition-colors hover:bg-blue-600 disabled:pointer-events-none disabled:opacity-50"
            >
              {t("settings.save")}
            </button>
          </div>
        </div>
      )}

      {/* 实时预览 */}
      <div className="space-y-sp-2 border-t border-line pt-sp-2">
        <span className="text-fs-11 text-ink-mute">{t("regex.preview")}</span>
        <Textarea
          value={preview}
          onChange={(e) => setPreview(e.target.value)}
          rows={4}
          placeholder="(OOC: 这是作者旁白) *她微笑着说* (JUST TESTING)"
        />
        {preview.trim() && (
          <div className="rounded-[var(--radius-md)] bg-surface-2 p-sp-2 text-fs-12 whitespace-pre-wrap text-ink">
            <span className="mb-sp-1 block text-fs-11 text-blue-600">{t("regex.result")}:</span>
            {applyRegexRules(
              preview,
              s.regexRules.filter((r) => r.enabled)
            )}
          </div>
        )}
        {/* 逐规则命中指示(34):哪些规则命中、替换了几处——可视化调试 */}
        {preview.trim() && (
          <div className="flex flex-wrap gap-sp-1">
            {s.regexRules
              .filter((r) => r.enabled)
              .map((r) => {
                // 与 applyRegexRules 保持同一口径：规则自带 flags 优先，缺省 "g"。
                // 旧实现硬编码 "g" —— 带 `i` 的导入规则预览命中数与实际替换不一致。
                const flags = r.flags || "g";
                const re = compileRegex(r.pattern, flags);
                if (!re) {
                  return (
                    <Badge key={r.id} tone="danger">
                      {r.name} ⚠
                    </Badge>
                  );
                }
                // 非全局规则 String.replace 只替换第一处，计数也按 1 算（与实际行为一致）
                const hits = flags.includes("g")
                  ? (preview.match(re) || []).length
                  : re.test(preview)
                    ? 1
                    : 0;
                return (
                  <Badge key={r.id} tone={hits > 0 ? "success" : "neutral"}>
                    {r.name} ×{hits}
                  </Badge>
                );
              })}
          </div>
        )}
      </div>
    </div>
  );
}

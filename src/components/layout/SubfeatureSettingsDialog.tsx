// components/layout/SubfeatureSettingsDialog.tsx — 子功能设置（分类壳契约 §5.2）
//
// 每个子功能旁的 ⚙ 打开本对话框：选择通用程度（全通用 / 子通用 / 专用）。
//   · 全通用：任何总功能顶层都出现；
//   · 子通用：只在所选总功能的顶层出现；
//   · 专用：只在所选总功能下所选子功能的附加条目里出现。
// 初始值 = 当前有效 scope；保存/恢复默认后写 store（持久化到 localStorage）并 toast。

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { showToast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n";
import { listSubfeatureCandidates, resolveEffectiveScope } from "@/lib/category-shell";
import type { PluginScope, ScopeLevel, TopCategory } from "@/plugins/types";
import { ROUTES, type RouteDef } from "@/router/routes";
import { useCategoryShellStore } from "@/stores/useCategoryShellStore";

export interface SubfeatureSettingsDialogProps {
  panelId: string | null;
  onClose: () => void;
}

const LEVEL_OPTIONS: readonly { level: ScopeLevel; labelKey: string; hintKey: string }[] = [
  { level: "global", labelKey: "category.scope.global", hintKey: "category.scope.globalHint" },
  { level: "top", labelKey: "category.scope.top", hintKey: "category.scope.topHint" },
  { level: "panel", labelKey: "category.scope.panel", hintKey: "category.scope.panelHint" },
];

export function SubfeatureSettingsDialog({ panelId, onClose }: SubfeatureSettingsDialogProps) {
  if (panelId === null) return null;
  const route = ROUTES[panelId];
  if (route === undefined) return null;
  return <Inner key={panelId} panelId={panelId} route={route} onClose={onClose} />;
}

interface InnerProps {
  panelId: string;
  route: RouteDef;
  onClose: () => void;
}

function Inner({ panelId, route, onClose }: InnerProps) {
  const t = useT();
  const topId = useId();
  const subId = useId();

  const overrides = useCategoryShellStore((s) => s.overrides);
  const top = useCategoryShellStore((s) => s.top);
  const setScope = useCategoryShellStore((s) => s.setScope);
  const resetScope = useCategoryShellStore((s) => s.resetScope);

  const allIds = Object.keys(ROUTES);
  const hasOverride = Object.prototype.hasOwnProperty.call(overrides, panelId);
  const current = resolveEffectiveScope(panelId, route.scope, route.category, overrides, allIds);

  const navPanels = Object.values(ROUTES).map((r) => ({ id: r.id, category: r.category }));
  const initialTop: TopCategory = current.top ?? top;
  const initialCandidates = listSubfeatureCandidates(navPanels, initialTop, panelId);

  const [level, setLevel] = useState<ScopeLevel>(current.level);
  const [topSel, setTopSel] = useState<TopCategory>(initialTop);
  const [subSel, setSubSel] = useState<string>(
    current.level === "panel" &&
      current.panel !== undefined &&
      initialCandidates.includes(current.panel)
      ? current.panel
      : (initialCandidates[0] ?? "")
  );

  const candidates = listSubfeatureCandidates(navPanels, topSel, panelId);
  const panelName = t(route.labelKey);

  const topOptions = [
    { value: "work", label: t("category.work") },
    { value: "entertain", label: t("category.entertain") },
  ];
  const subOptions = candidates.flatMap((id) => {
    const r = ROUTES[id];
    return r === undefined ? [] : [{ value: id, label: t(r.labelKey) }];
  });

  const handleTopChange = (value: string) => {
    const nextTop: TopCategory = value === "entertain" ? "entertain" : "work";
    setTopSel(nextTop);
    const nextCandidates = listSubfeatureCandidates(navPanels, nextTop, panelId);
    setSubSel(nextCandidates[0] ?? "");
  };

  const saveDisabled = level === "panel" && candidates.length === 0;

  const handleSave = () => {
    if (saveDisabled) return;
    let scope: PluginScope;
    if (level === "global") scope = { level: "global" };
    else if (level === "top") scope = { level: "top", top: topSel };
    else scope = { level: "panel", top: topSel, panel: subSel };
    if (!setScope(panelId, scope)) return;
    showToast("success", t("category.savedToast", { name: panelName }));
    onClose();
  };

  const handleReset = () => {
    if (!resetScope(panelId)) return;
    showToast("success", t("category.resetToast", { name: panelName }));
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        <>
          <span>{t("category.settingsTitle")}</span>
          <span className="ml-sp-2 text-fs-12 font-normal text-ink-mute">{panelName}</span>
        </>
      }
      closeLabel={t("category.cancel")}
      footer={
        <>
          {hasOverride && (
            <Button variant="ghost" data-testid="scope-reset" onClick={handleReset}>
              {t("category.reset")}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t("category.cancel")}
          </Button>
          <Button
            variant="primary"
            data-testid="scope-save"
            disabled={saveDisabled}
            onClick={handleSave}
          >
            {t("category.save")}
          </Button>
        </>
      }
    >
      <fieldset className="space-y-sp-2 border-0 p-0">
        <legend className="mb-sp-2 text-fs-12 font-medium text-ink-dim">
          {t("category.scopeLabel")}
        </legend>
        {LEVEL_OPTIONS.map((opt) => (
          <label
            key={opt.level}
            className="flex cursor-pointer items-start gap-sp-2 rounded-[var(--radius-sm)] border border-line p-sp-2 transition-colors hover:bg-surface-2"
          >
            <input
              type="radio"
              name="category-scope-level"
              value={opt.level}
              data-testid={`scope-radio-${opt.level}`}
              checked={level === opt.level}
              onChange={() => setLevel(opt.level)}
              className="mt-0.5 shrink-0"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-fs-13 font-medium text-ink">{t(opt.labelKey)}</span>
              <span className="text-fs-12 text-ink-mute">{t(opt.hintKey)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {(level === "top" || level === "panel") && (
        <div className="mt-sp-3 flex flex-col gap-sp-1">
          <label htmlFor={topId} className="text-fs-12 text-ink-dim">
            {t("category.scope.topField")}
          </label>
          <Select
            id={topId}
            data-testid="scope-top-select"
            aria-label={t("category.scope.topField")}
            value={topSel}
            onChange={handleTopChange}
            options={topOptions}
          />
        </div>
      )}

      {level === "panel" &&
        (candidates.length === 0 ? (
          <p data-testid="scope-no-subfeature" className="mt-sp-3 text-fs-12 text-ink-mute">
            {t("category.scope.noSubfeature")}
          </p>
        ) : (
          <div className="mt-sp-3 flex flex-col gap-sp-1">
            <label htmlFor={subId} className="text-fs-12 text-ink-dim">
              {t("category.scope.panelField")}
            </label>
            <Select
              id={subId}
              data-testid="scope-subfeature-select"
              aria-label={t("category.scope.panelField")}
              value={subSel}
              onChange={(v) => setSubSel(v)}
              options={subOptions}
            />
          </div>
        ))}
    </Dialog>
  );
}

// panels/skills/SkillList.tsx — 技能库左栏：搜索 / 新建 / 重新生成投影 / 列表行（选中、编辑、删除确认）。
import type { ReactNode } from "react";
import { Pencil, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { Button, Input, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import type { SkillsController } from "./useSkills";
import css from "./skills.module.css";

export function SkillList({ c }: { c: SkillsController }): ReactNode {
  const { t } = c;
  return (
    <aside
      className={css.sidebar}
      data-testid="skills-list"
      aria-label={t("panel.skills.tab.store")}
    >
      <div className={css.listToolbar}>
        <Input
          className={css.search ?? ""}
          value={c.search}
          onChange={(event) => {
            c.setSearch(event.target.value);
          }}
          placeholder={t("panel.skills.searchPlaceholder")}
          aria-label={t("panel.skills.searchLabel")}
          data-testid="skills-search"
        />
        <Button
          variant="primary"
          size="sm"
          icon={<Plus aria-hidden="true" />}
          onClick={c.openNew}
          disabled={c.readOnly || c.busy}
          data-testid="skills-new"
        >
          {t("panel.skills.new")}
        </Button>
      </div>
      <div className={css.listMeta}>
        <span className={css.count} data-testid="skills-count">
          {t("panel.skills.count", { n: c.filtered.length })}
        </span>
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshCw aria-hidden="true" />}
          onClick={c.regenerate}
          disabled={c.readOnly || c.busy}
          data-testid="skills-regenerate"
        >
          {t("panel.skills.regenerate")}
        </Button>
      </div>

      {c.filtered.length === 0 ? (
        <EmptyState
          icon={<Sparkles aria-hidden="true" />}
          title={c.skills.length === 0 ? t("panel.skills.empty") : t("panel.skills.noMatch")}
          description={
            c.skills.length === 0 ? t("panel.skills.emptyHint") : t("panel.skills.noMatchHint")
          }
          testId="skills-empty"
        />
      ) : (
        <ul className={css.list}>
          {c.filtered.map((skill) => {
            const selected = c.selectedId === skill.id;
            const deleting = c.pendingDelete === skill.id;
            return (
              <li
                key={skill.id}
                className={css.row}
                data-testid={`skill-row-${skill.id}`}
                data-selected={selected ? "true" : "false"}
              >
                <button
                  type="button"
                  className={css.rowMain}
                  aria-pressed={selected}
                  onClick={() => {
                    c.selectSkill(skill.id);
                  }}
                >
                  <span className={css.rowTitleLine}>
                    <span className={css.rowTitle}>{skill.name}</span>
                    {skill.liteEnabled ? (
                      <Tag tone="info" className={css.badge}>
                        {t("panel.skills.liteBadge")}
                      </Tag>
                    ) : null}
                    {skill.category !== "" ? (
                      <Tag tone="outline" className={css.badge}>
                        {skill.category}
                      </Tag>
                    ) : null}
                  </span>
                  <span className={css.rowSub}>
                    {skill.description !== "" ? skill.description : skill.slug}
                  </span>
                </button>
                <span className={css.rowActions}>
                  {deleting ? (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          c.confirmDelete(skill);
                        }}
                        disabled={c.busy || c.readOnly}
                        data-testid={`skill-confirm-delete-${skill.id}`}
                      >
                        {t("panel.skills.confirmDelete")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={c.cancelDelete}
                        data-testid={`skill-cancel-delete-${skill.id}`}
                      >
                        {t("panel.skills.cancel")}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Pencil aria-hidden="true" />}
                        aria-label={t("panel.skills.action.edit")}
                        title={t("panel.skills.action.edit")}
                        onClick={() => {
                          c.openEdit(skill);
                        }}
                        disabled={c.readOnly || c.busy}
                        data-testid={`skill-edit-${skill.id}`}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Trash2 aria-hidden="true" />}
                        aria-label={t("panel.skills.action.delete")}
                        title={t("panel.skills.action.delete")}
                        onClick={() => {
                          c.askDelete(skill.id);
                        }}
                        disabled={c.readOnly || c.busy}
                        data-testid={`skill-delete-${skill.id}`}
                      />
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

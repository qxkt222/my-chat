// panels/skills/SkillEditor.tsx — 技能新建/编辑表单：SKILL.md 内容（systemPrompt + frontmatter 字段）
// 与旧字段（model / temperature / liteEnabled / tools / memoryTags）的编辑；校验失败不发 save。
import type { ReactNode } from "react";
import { Save, X } from "lucide-react";
import { Button, Checkbox, Input } from "@/ui/primitives";
import type { SkillsController } from "./useSkills";
import css from "./skills.module.css";

export function SkillEditor({ c }: { c: SkillsController }): ReactNode {
  const { t } = c;
  const draft = c.editor;
  if (draft === null) return null;
  const editing = draft.id !== null;

  return (
    <form
      className={css.editor}
      data-testid="skill-editor"
      onSubmit={(event) => {
        event.preventDefault();
        c.saveDraft();
      }}
    >
      <div className={css.editorHead}>
        <h2 className={css.detailTitle} data-testid="skill-editor-title">
          {editing
            ? t("panel.skills.editor.editTitle", { name: draft.name })
            : t("panel.skills.editor.newTitle")}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          icon={<X aria-hidden="true" />}
          aria-label={t("panel.skills.cancel")}
          title={t("panel.skills.cancel")}
          onClick={c.closeEditor}
          data-testid="skill-editor-close"
        />
      </div>

      <div className={css.formGrid}>
        <label className={css.field}>
          <span className={css.label}>{t("panel.skills.editor.name")}</span>
          <Input
            value={draft.name}
            onChange={(event) => {
              c.patchDraft({ name: event.target.value });
            }}
            placeholder={t("panel.skills.editor.namePlaceholder")}
            aria-invalid={c.editorErrors.name !== undefined}
            data-testid="skill-field-name"
          />
          {c.editorErrors.name !== undefined ? (
            <span className={css.fieldError} role="alert" data-testid="skill-field-error-name">
              {t(c.editorErrors.name)}
            </span>
          ) : null}
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panel.skills.editor.category")}</span>
          <Input
            value={draft.category}
            onChange={(event) => {
              c.patchDraft({ category: event.target.value });
            }}
            placeholder={t("panel.skills.editor.categoryPlaceholder")}
            data-testid="skill-field-category"
          />
        </label>

        <label className={`${css.field} ${css.fieldWide}`}>
          <span className={css.label}>{t("panel.skills.editor.description")}</span>
          <Input
            value={draft.description}
            onChange={(event) => {
              c.patchDraft({ description: event.target.value });
            }}
            placeholder={t("panel.skills.editor.descriptionPlaceholder")}
            data-testid="skill-field-description"
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panel.skills.editor.model")}</span>
          <Input
            value={draft.model}
            onChange={(event) => {
              c.patchDraft({ model: event.target.value });
            }}
            placeholder={t("panel.skills.editor.modelPlaceholder")}
            data-testid="skill-field-model"
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panel.skills.editor.temperature")}</span>
          <Input
            value={draft.temperature}
            onChange={(event) => {
              c.patchDraft({ temperature: event.target.value });
            }}
            placeholder={t("panel.skills.editor.temperaturePlaceholder")}
            inputMode="decimal"
            aria-invalid={c.editorErrors.temperature !== undefined}
            data-testid="skill-field-temperature"
          />
          {c.editorErrors.temperature !== undefined ? (
            <span
              className={css.fieldError}
              role="alert"
              data-testid="skill-field-error-temperature"
            >
              {t(c.editorErrors.temperature)}
            </span>
          ) : null}
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panel.skills.editor.tags")}</span>
          <Input
            value={draft.tagsText}
            onChange={(event) => {
              c.patchDraft({ tagsText: event.target.value });
            }}
            placeholder={t("panel.skills.editor.tagsPlaceholder")}
            data-testid="skill-field-tags"
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panel.skills.editor.memoryTags")}</span>
          <Input
            value={draft.memoryTagsText}
            onChange={(event) => {
              c.patchDraft({ memoryTagsText: event.target.value });
            }}
            placeholder={t("panel.skills.editor.memoryTagsPlaceholder")}
            data-testid="skill-field-memory-tags"
          />
        </label>

        <label className={`${css.field} ${css.fieldWide}`}>
          <span className={css.label}>{t("panel.skills.editor.prompt")}</span>
          <textarea
            className={css.textarea}
            rows={8}
            value={draft.systemPrompt}
            onChange={(event) => {
              c.patchDraft({ systemPrompt: event.target.value });
            }}
            placeholder={t("panel.skills.editor.promptPlaceholder")}
            data-testid="skill-field-prompt"
          />
        </label>

        <label className={`${css.field} ${css.fieldWide}`}>
          <span className={css.label}>{t("panel.skills.editor.tools")}</span>
          <textarea
            className={css.textarea}
            rows={3}
            value={draft.toolsText}
            onChange={(event) => {
              c.patchDraft({ toolsText: event.target.value });
            }}
            placeholder={t("panel.skills.editor.toolsPlaceholder")}
            data-testid="skill-field-tools"
          />
        </label>
      </div>

      <div className={css.liteRow}>
        <Checkbox
          checked={draft.liteEnabled}
          onChange={(next) => {
            c.patchDraft({ liteEnabled: next });
          }}
          disabled={c.readOnly || c.busy}
          label={t("panel.skills.editor.lite")}
        />
        <span className={css.hint}>{t("panel.skills.editor.liteHint")}</span>
      </div>

      <div className={css.formActions}>
        <Button
          variant="primary"
          size="sm"
          type="submit"
          icon={<Save aria-hidden="true" />}
          disabled={c.busy || c.readOnly}
          data-testid="skill-editor-save"
        >
          {c.busy ? t("panel.skills.saving") : t("panel.skills.editor.save")}
        </Button>
        <Button variant="ghost" size="sm" onClick={c.closeEditor} data-testid="skill-editor-cancel">
          {t("panel.skills.cancel")}
        </Button>
      </div>
    </form>
  );
}

// panels/skills/SkillDetail.tsx — 技能详情：元数据 / 系统提示词 / 工具白名单映射 / 旧字段适配 /
// SKILL.md 预览 / 调用预览 / 对话模式开关 / 编辑与删除。
import type { ReactNode } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button, Switch, Tag } from "@/ui/primitives";
import {
  describeSkillError,
  formatIsoTime,
  invocationCommand,
  legacyEntries,
  renderSkillMarkdown,
  toolKindLabelKey,
} from "./logic";
import type { SkillView } from "./types";
import type { SkillsController } from "./useSkills";
import css from "./skills.module.css";

function MetaRow({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className={css.metaRow}>
      <dt className={css.metaLabel}>{label}</dt>
      <dd className={css.metaValue}>{children}</dd>
    </div>
  );
}

export function SkillDetail({ c, skill }: { c: SkillsController; skill: SkillView }): ReactNode {
  const { t } = c;
  const legacy = legacyEntries(skill);
  const deleting = c.pendingDelete === skill.id;
  const md = renderSkillMarkdown(skill);

  return (
    <article className={css.detail} data-testid="skill-detail" data-skill-id={skill.id}>
      <div className={css.detailHead}>
        <div className={css.detailTitleLine}>
          <h2 className={css.detailTitle} data-testid="skill-detail-name">
            {skill.name}
          </h2>
          {skill.liteEnabled ? (
            <Tag tone="info">{t("panel.skills.liteBadge")}</Tag>
          ) : (
            <Tag tone="quiet">{t("panel.skills.liteOffBadge")}</Tag>
          )}
          {skill.category !== "" ? <Tag tone="outline">{skill.category}</Tag> : null}
        </div>
        <div className={css.detailActions}>
          <Button
            variant="outline"
            size="sm"
            icon={<Pencil aria-hidden="true" />}
            onClick={() => {
              c.openEdit(skill);
            }}
            disabled={c.readOnly || c.busy}
            data-testid="skill-detail-edit"
          >
            {t("panel.skills.action.edit")}
          </Button>
          {deleting ? (
            <>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  c.confirmDelete(skill);
                }}
                disabled={c.busy || c.readOnly}
                data-testid="skill-detail-confirm-delete"
              >
                {t("panel.skills.confirmDelete")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={c.cancelDelete}
                data-testid="skill-detail-cancel-delete"
              >
                {t("panel.skills.cancel")}
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              size="sm"
              icon={<Trash2 aria-hidden="true" />}
              onClick={() => {
                c.askDelete(skill.id);
              }}
              disabled={c.readOnly || c.busy}
              data-testid="skill-detail-delete"
            >
              {t("panel.skills.action.delete")}
            </Button>
          )}
        </div>
      </div>

      {deleting ? (
        <p className={css.dangerLine} role="alert" data-testid="skill-delete-confirm-text">
          {t("panel.skills.deleteConfirm", { name: skill.name })}
        </p>
      ) : null}

      <p className={css.detailDesc} data-testid="skill-detail-description">
        {skill.description !== "" ? skill.description : t("panel.skills.none")}
      </p>

      <div className={css.liteRow}>
        <Switch
          checked={skill.liteEnabled}
          onChange={() => {
            c.toggleLite(skill);
          }}
          disabled={c.readOnly || c.busy}
          label={t("panel.skills.detail.lite")}
        />
        <div className={css.liteText}>
          <span className={css.liteLabel}>{t("panel.skills.detail.lite")}</span>
          <span className={css.hint}>{t("panel.skills.detail.liteHint")}</span>
        </div>
      </div>

      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t("panel.skills.detail.meta")}</h3>
        <dl className={css.metaGrid}>
          <MetaRow label={t("panel.skills.detail.slug")}>
            <code className={css.code}>{skill.slug}</code>
          </MetaRow>
          <MetaRow label={t("panel.skills.detail.category")}>
            {skill.category !== "" ? skill.category : t("panel.skills.none")}
          </MetaRow>
          <MetaRow label={t("panel.skills.detail.model")}>
            {skill.model !== "" ? skill.model : t("panel.skills.none")}
          </MetaRow>
          <MetaRow label={t("panel.skills.detail.temperature")}>
            {skill.temperature === null ? t("panel.skills.none") : String(skill.temperature)}
          </MetaRow>
          <MetaRow label={t("panel.skills.detail.tags")}>
            {skill.tags.length > 0 ? (
              <span className={css.tagList}>
                {skill.tags.map((tag) => (
                  <Tag key={tag} tone="neutral">
                    {tag}
                  </Tag>
                ))}
              </span>
            ) : (
              t("panel.skills.none")
            )}
          </MetaRow>
          <MetaRow label={t("panel.skills.detail.memoryTags")}>
            {skill.memoryTags.length > 0 ? (
              <span className={css.tagList}>
                {skill.memoryTags.map((tag) => (
                  <Tag key={tag} tone="neutral">
                    {tag}
                  </Tag>
                ))}
              </span>
            ) : (
              t("panel.skills.none")
            )}
          </MetaRow>
        </dl>
        <p className={css.metaFoot}>
          <span className={css.monoSmall}>{skill.dshSkillFile}</span>
          <span className={css.monoSmall}>
            {t("panel.skills.detail.updatedAt", { time: formatIsoTime(skill.updatedAt) })}
          </span>
        </p>
      </section>

      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t("panel.skills.detail.prompt")}</h3>
        <pre className={css.promptBlock} data-testid="skill-detail-prompt">
          {skill.systemPrompt !== "" ? skill.systemPrompt : t("panel.skills.detail.promptEmpty")}
        </pre>
      </section>

      <section className={css.section} data-testid="skill-tools-section">
        <h3 className={css.sectionTitle}>{t("panel.skills.tools.title")}</h3>
        {c.allowLoading ? (
          <p className={css.hint} data-testid="skill-tools-loading">
            {t("panel.skills.tools.loading")}
          </p>
        ) : c.allowError !== null ? (
          <p className={css.errorLine} role="alert" data-testid="skill-tools-error">
            {t("panel.skills.tools.loadError", { message: describeSkillError(t, c.allowError) })}
          </p>
        ) : c.allow !== null ? (
          <div className={css.toolAllow}>
            {c.allow.tools.length === 0 && c.allow.mapped.length === 0 ? (
              <p className={css.hint} data-testid="skill-tools-empty">
                {t("panel.skills.tools.empty")}
              </p>
            ) : null}
            {c.allow.mapped.length > 0 ? (
              <>
                <p className={css.subHeading}>{t("panel.skills.tools.mapped")}</p>
                <ul className={css.plainList}>
                  {c.allow.mapped.map((entry, index) => (
                    <li
                      key={`${entry.ref}-${index}`}
                      className={css.allowRow}
                      data-testid="skill-allow-entry"
                    >
                      <code className={css.code}>{entry.ref}</code>
                      <span className={css.arrow} aria-hidden="true">
                        →
                      </span>
                      <code className={css.code} data-testid="skill-allow-tool">
                        {entry.tool}
                      </code>
                      <Tag tone="outline">{t(toolKindLabelKey(entry.kind))}</Tag>
                    </li>
                  ))}
                </ul>
                <p className={css.count} data-testid="skill-allow-count">
                  {t("panel.skills.tools.allowCount", { n: c.allow.allow.length })}
                </p>
              </>
            ) : null}
            {c.allow.unmapped.length > 0 ? (
              <>
                <p className={css.warnHeading}>{t("panel.skills.tools.unmapped")}</p>
                <ul className={css.plainList}>
                  {c.allow.unmapped.map((ref, index) => (
                    <li
                      key={`${ref}-${index}`}
                      className={css.allowRow}
                      data-testid="skill-allow-unmapped"
                    >
                      <code className={css.code}>{ref}</code>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}
      </section>

      {legacy.length > 0 ? (
        <section className={css.section} data-testid="skill-legacy">
          <h3 className={css.sectionTitle}>{t("panel.skills.legacy.title")}</h3>
          <p className={css.hint}>{t("panel.skills.legacy.hint")}</p>
          <dl className={css.metaGrid}>
            {legacy.map((entry) => (
              <MetaRow key={entry.key} label={entry.key}>
                <code className={css.code} data-testid={`skill-legacy-${entry.key}`}>
                  {entry.value}
                </code>
              </MetaRow>
            ))}
          </dl>
        </section>
      ) : null}

      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t("panel.skills.md.title")}</h3>
        <p className={css.hint}>{t("panel.skills.md.hint", { file: skill.dshSkillFile })}</p>
        <pre className={css.mdPreview} data-testid="skill-md-preview">
          {md}
        </pre>
      </section>

      <section className={css.section} data-testid="skill-invoke-preview">
        <h3 className={css.sectionTitle}>{t("panel.skills.invoke.title")}</h3>
        <ul className={css.invokeList}>
          <li>
            <code className={css.code}>{invocationCommand(skill.slug)}</code>{" "}
            <span>{t("panel.skills.invoke.slash", { slug: skill.slug })}</span>
          </li>
          <li>{t("panel.skills.invoke.promptHint")}</li>
          <li data-testid="skill-invoke-lite">
            {skill.liteEnabled ? t("panel.skills.invoke.liteOn") : t("panel.skills.invoke.liteOff")}
          </li>
          <li>
            {c.allow !== null && c.allow.allow.length > 0
              ? t("panel.skills.invoke.tools", { n: c.allow.allow.length })
              : t("panel.skills.invoke.toolsNone")}
          </li>
          {skill.memoryTags.length > 0 ? (
            <li>{t("panel.skills.invoke.memory", { tags: skill.memoryTags.join(", ") })}</li>
          ) : null}
          {skill.model !== "" ? (
            <li>{t("panel.skills.invoke.model", { model: skill.model })}</li>
          ) : null}
          {skill.temperature !== null ? (
            <li>{t("panel.skills.invoke.temperature", { value: String(skill.temperature) })}</li>
          ) : null}
          <li>{t("panel.skills.invoke.slugLine", { slug: skill.slug })}</li>
        </ul>
      </section>
    </article>
  );
}

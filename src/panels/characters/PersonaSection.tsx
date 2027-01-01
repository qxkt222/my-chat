// panels/characters/PersonaSection.tsx — 「我的角色」（Persona）管理区（内核 `chat` ns 的 tavern.*Persona）。
// 列表 + 新建/编辑（名称 + 描述）+ 设为当前扮演（tavern.patchGlobal.activePersonaId）+ 删除。

import { useState, type ReactNode } from "react";
import { Plus, Star, Trash2, UserRound } from "lucide-react";
import type { Persona } from "@/types";
import { Button, Input, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { CharactersTranslate } from "./i18n";
import css from "./CharactersPanel.module.css";

export interface PersonaSectionProps {
  personas: readonly Persona[];
  activePersonaId: string;
  loading: boolean;
  error: string | null;
  t: CharactersTranslate;
  onRetry(): void;
  onSave(input: { id: string | null; name: string; description: string }): Promise<void>;
  onDelete(persona: Persona): void;
  onSetActive(persona: Persona): void;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function PersonaSection(props: PersonaSectionProps): ReactNode {
  const { personas, activePersonaId, loading, error, t, onRetry, onSave, onDelete, onSetActive } =
    props;
  const [editing, setEditing] = useState<{
    id: string | null;
    name: string;
    description: string;
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const startNew = (): void => {
    setEditing({ id: null, name: "", description: "" });
    setFormError(null);
  };
  const startEdit = (p: Persona): void => {
    setEditing({ id: p.id, name: p.name, description: p.description });
    setFormError(null);
  };
  const submit = async (): Promise<void> => {
    if (editing === null) return;
    const name = editing.name.trim();
    if (name === "") {
      setFormError(t("characters.panel.personaNameRequired"));
      return;
    }
    setBusy(true);
    try {
      await onSave({ id: editing.id, name, description: editing.description.trim() });
      setEditing(null);
      setFormError(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={css.personaSection} data-testid="persona-section">
      <header className={css.sectionHeader}>
        <div className={css.headerText}>
          <h2 className={css.sectionTitle}>{t("persona.title")}</h2>
          <p className={css.subtitle}>{t("persona.subtitle")}</p>
        </div>
        <Button
          variant="primary"
          size="sm"
          data-testid="persona-new"
          icon={<Plus size={14} aria-hidden="true" />}
          onClick={startNew}
        >
          {t("characters.panel.personaCreate")}
        </Button>
      </header>

      {editing !== null && (
        <div className={css.personaForm} data-testid="persona-form">
          <h3 className={css.personaFormTitle}>
            {editing.id === null
              ? t("characters.panel.personaCreate")
              : t("characters.panel.personaEdit")}
          </h3>
          {formError !== null && (
            <div className={css.editorError} role="alert" data-testid="persona-form-error">
              {formError}
            </div>
          )}
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("persona.name")}</span>
            <Input
              data-testid="persona-name"
              value={editing.name}
              placeholder={t("characters.panel.personaNamePlaceholder")}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("char.description")}</span>
            <textarea
              className={css.textarea}
              data-testid="persona-description"
              rows={3}
              placeholder={t("characters.panel.personaDescPlaceholder")}
              value={editing.description}
              onChange={(e) => setEditing({ ...editing, description: e.target.value })}
            />
          </label>
          <span className={css.hint}>{t("characters.panel.personaBindHint")}</span>
          <div className={css.formActions}>
            <Button
              variant="outline"
              size="sm"
              data-testid="persona-cancel"
              onClick={() => {
                setEditing(null);
                setFormError(null);
              }}
            >
              {t("characters.panel.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-testid="persona-save"
              disabled={busy}
              onClick={() => {
                void submit();
              }}
            >
              {t("characters.panel.save")}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <LoadingState label={t("characters.panel.loading")} testId="persona-loading" />
      ) : error !== null ? (
        <ErrorState
          title={t("characters.panel.loadFailed", { error: "" }).trim()}
          message={error}
          testId="persona-error"
          actions={
            <Button variant="outline" size="sm" data-testid="persona-retry" onClick={onRetry}>
              {t("characters.panel.retry")}
            </Button>
          }
        />
      ) : personas.length === 0 ? (
        <EmptyState
          title={t("persona.title")}
          description={t("characters.panel.personaEmpty")}
          icon={<UserRound size={24} aria-hidden="true" />}
          testId="persona-empty"
          action={
            <Button variant="primary" size="sm" data-testid="persona-empty-new" onClick={startNew}>
              {t("characters.panel.personaCreate")}
            </Button>
          }
        />
      ) : (
        <ul className={css.personaList} data-testid="persona-list">
          {personas.map((p) => {
            const active = p.id === activePersonaId;
            return (
              <li key={p.id} className={css.personaRow} data-testid={`persona-row-${p.id}`}>
                <div className={css.personaInfo}>
                  <div className={css.personaNameRow}>
                    <span className={css.personaName}>{p.name}</span>
                    {active && <Tag tone="success">{t("characters.panel.personaActive")}</Tag>}
                  </div>
                  {p.description !== "" && <p className={css.personaDesc}>{p.description}</p>}
                </div>
                <div className={css.personaActions}>
                  {!active && (
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid={`persona-activate-${p.id}`}
                      icon={<Star size={14} aria-hidden="true" />}
                      onClick={() => {
                        onSetActive(p);
                      }}
                    >
                      {t("characters.panel.personaSetActive")}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid={`persona-edit-${p.id}`}
                    onClick={() => {
                      startEdit(p);
                    }}
                  >
                    {t("char.edit")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid={`persona-delete-${p.id}`}
                    icon={<Trash2 size={14} aria-hidden="true" />}
                    onClick={() => {
                      onDelete(p);
                    }}
                  >
                    {t("characters.panel.personaDelete")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** 新建人设的默认记录工厂（时间戳 + uuid）。 */
export function newPersona(name: string, description: string): Persona {
  return { id: crypto.randomUUID(), name, description, avatarPath: "", created_at: nowIso() };
}

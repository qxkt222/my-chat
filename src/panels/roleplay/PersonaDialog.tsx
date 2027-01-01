// panels/roleplay/PersonaDialog.tsx — Persona（我的角色）管理：列表 / 新建 / 编辑 / 删除 / 设为全局激活。
// 数据面：chat/tavern.listPersonas · putPersona {record} · deletePersona {id} · patchGlobal {patch:{activePersonaId}}（父组件执行）。
import { useState, type ReactNode } from "react";
import type { Persona } from "@/types";
import type { RoleplayT } from "./types";
import css from "./roleplay.module.css";

export interface PersonaDialogProps {
  t: RoleplayT;
  personas: readonly Persona[];
  activePersonaId: string | null;
  onSave: (persona: Persona) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
  onActivate: (id: string) => Promise<boolean>;
  onClose: () => void;
}

export function PersonaDialog(props: PersonaDialogProps): ReactNode {
  const { t, personas, activePersonaId } = props;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);

  const resetForm = (): void => {
    setEditingId(null);
    setCreating(false);
    setName("");
    setDescription("");
  };

  const startCreate = (): void => {
    setCreating(true);
    setEditingId(null);
    setName("");
    setDescription("");
  };

  const startEdit = (persona: Persona): void => {
    setCreating(false);
    setEditingId(persona.id);
    setName(persona.name);
    setDescription(persona.description);
  };

  const save = (): void => {
    const trimmed = name.trim();
    if (trimmed === "" || busy) return;
    const existing = editingId !== null ? personas.find((p) => p.id === editingId) : undefined;
    const persona: Persona =
      existing !== undefined
        ? { ...existing, name: trimmed, description: description.trim() }
        : {
            id: crypto.randomUUID(),
            name: trimmed,
            description: description.trim(),
            avatarPath: "",
            created_at: new Date().toISOString(),
          };
    setBusy(true);
    void props.onSave(persona).then((ok) => {
      setBusy(false);
      if (ok) resetForm();
    });
  };

  const remove = (id: string): void => {
    if (busy) return;
    setBusy(true);
    void props.onDelete(id).then((ok) => {
      setBusy(false);
      if (ok && editingId === id) resetForm();
    });
  };

  const activate = (id: string): void => {
    if (busy) return;
    setBusy(true);
    void props.onActivate(id).then(() => {
      setBusy(false);
    });
  };

  const formOpen = creating || editingId !== null;

  return (
    <div
      className={css.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={t("panel.roleplay.persona.title")}
      data-testid="rp-persona-dialog"
    >
      <div className={css.dialog}>
        <header className={css.dialogHead}>
          <h3 className={css.dialogTitle}>{t("panel.roleplay.persona.title")}</h3>
          <button
            type="button"
            className={css.iconButton}
            data-testid="rp-persona-close"
            aria-label={t("panel.roleplay.close")}
            title={t("panel.roleplay.close")}
            onClick={props.onClose}
          >
            ✕
          </button>
        </header>
        <div className={css.dialogBody}>
          <p className={css.hint}>{t("panel.roleplay.persona.desc")}</p>

          <div className={css.inlineRow}>
            <button
              type="button"
              className={css.primaryButton}
              data-testid="rp-persona-new"
              onClick={startCreate}
            >
              {t("panel.roleplay.persona.new")}
            </button>
          </div>

          {personas.length === 0 && (
            <p className={css.hint} data-testid="rp-persona-empty">
              {t("panel.roleplay.persona.empty")}
            </p>
          )}

          {personas.length > 0 && (
            <ul className={css.plainList} data-testid="rp-persona-list">
              {personas.map((persona) => {
                const active = persona.id === activePersonaId;
                return (
                  <li
                    key={persona.id}
                    className={css.listCard}
                    data-testid={`rp-persona-item-${persona.id}`}
                  >
                    <div className={css.listCardHead}>
                      <span className={css.subTitle}>
                        {persona.name !== "" ? persona.name : persona.id}
                      </span>
                      {active && (
                        <span
                          className={css.okChip}
                          data-testid={`rp-persona-active-${persona.id}`}
                        >
                          {t("panel.roleplay.persona.active")}
                        </span>
                      )}
                    </div>
                    {persona.description !== "" && (
                      <div className={css.listCardBody}>{persona.description}</div>
                    )}
                    <div className={css.listCardActions}>
                      <button
                        type="button"
                        className={css.textButton}
                        data-testid={`rp-persona-activate-${persona.id}`}
                        disabled={busy || active}
                        onClick={() => activate(persona.id)}
                      >
                        {t("panel.roleplay.persona.setActive")}
                      </button>
                      <button
                        type="button"
                        className={css.textButton}
                        data-testid={`rp-persona-edit-${persona.id}`}
                        onClick={() => startEdit(persona)}
                      >
                        {t("panel.roleplay.edit")}
                      </button>
                      <button
                        type="button"
                        className={css.dangerButton}
                        data-testid={`rp-persona-delete-${persona.id}`}
                        disabled={busy}
                        onClick={() => remove(persona.id)}
                      >
                        {t("panel.roleplay.delete")}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {formOpen && (
            <section className={css.formSection} data-testid="rp-persona-form">
              <div className={css.subTitle}>
                {creating
                  ? t("panel.roleplay.persona.newTitle")
                  : t("panel.roleplay.persona.editTitle")}
              </div>
              <input
                className={css.textInput}
                data-testid="rp-persona-name"
                value={name}
                placeholder={t("panel.roleplay.persona.namePlaceholder")}
                aria-label={t("panel.roleplay.persona.namePlaceholder")}
                onChange={(event) => setName(event.currentTarget.value)}
              />
              <textarea
                className={css.textArea}
                data-testid="rp-persona-desc"
                rows={3}
                value={description}
                placeholder={t("panel.roleplay.persona.descPlaceholder")}
                aria-label={t("panel.roleplay.persona.descPlaceholder")}
                onChange={(event) => setDescription(event.currentTarget.value)}
              />
              <div className={css.inlineRow}>
                <button
                  type="button"
                  className={css.primaryButton}
                  data-testid="rp-persona-save"
                  disabled={busy || name.trim() === ""}
                  onClick={save}
                >
                  {t("panel.roleplay.save")}
                </button>
                <button
                  type="button"
                  className={css.textButton}
                  data-testid="rp-persona-cancel"
                  onClick={resetForm}
                >
                  {t("panel.roleplay.cancel")}
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

// panels/characters/CharacterEditor.tsx — 角色卡编辑器弹窗（字段级保留 + 头像 + 内嵌世界书 + 转人设）。
//
// · 以传入卡片为底做 `{...form}` 展开，只覆盖表单暴露的字段：extensions / presetId / lorebookIds /
//   character_book 的 name/scan_depth/token_budget 与条目高级字段（constant/selective/keyssecondary…）
//   经 mergeLoreBook 原样保留（lib/character-card/lore.ts）。
// · 头像：点选图片 → pickImage()（面板注入：host.dialog.openFile + host.fs.readBytes + 5MB 限额）；
//   保存时把字节交给 onSave（面板写 <filesRoot>/characters/avatars/<id>.png 并回填 avatarPath）。

import { useState, type ReactNode } from "react";
import type { CharacterCard } from "@/types";
import { loreEntriesToText, mergeLoreBook } from "@/lib/character-card";
import { Button, Input, Modal, SegmentedTabs, Tag } from "@/ui/primitives";
import type { CharactersTranslate } from "./i18n";
import { CharacterAvatar } from "./CharacterAvatar";
import type { CharactersClient } from "./data";
import css from "./CharactersPanel.module.css";

export interface EditorSavePayload {
  card: CharacterCard;
  /** 新选的头像字节（null = 未更换）。 */
  avatarBytes: Uint8Array | null;
  /** 用户点了「移除头像」：保存时删除头像文件并清空 avatarPath。 */
  clearAvatar: boolean;
}

export interface CharacterEditorProps {
  card: CharacterCard;
  isNew: boolean;
  client: Pick<CharactersClient, "readAvatarDataUrl">;
  t: CharactersTranslate;
  /** 选一张头像图片并读成字节；取消返回 null；超限时抛错。 */
  pickImage(): Promise<Uint8Array | null>;
  onCancel(): void;
  /** 保存（失败时抛错，编辑器内联展示错误并保持打开）。 */
  onSave(payload: EditorSavePayload): Promise<void>;
  /** 把当前表单的 name + description 转成一个「我的角色」人设。 */
  onConvertToPersona(name: string, description: string): Promise<void>;
}

type SectionId = "basic" | "persona" | "dialogue" | "advanced";

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function splitTags(text: string): string[] {
  return text
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function CharacterEditor(props: CharacterEditorProps): ReactNode {
  const { card, isNew, client, t, pickImage, onCancel, onSave, onConvertToPersona } = props;
  const [form, setForm] = useState<CharacterCard>(() => ({ ...card }));
  const [section, setSection] = useState<SectionId>("basic");
  const [tagsText, setTagsText] = useState(() => card.tags.join(", "));
  const [altText, setAltText] = useState(() => card.alternate_greetings.join("\n"));
  const [loreText, setLoreText] = useState(() =>
    loreEntriesToText(card.character_book?.entries ?? [])
  );
  const [depthText, setDepthText] = useState(() => card.depth_prompt?.prompt ?? "");
  const [depthValue, setDepthValue] = useState(() => String(card.depth_prompt?.depth ?? 4));
  const [avatarBytes, setAvatarBytes] = useState<Uint8Array | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [clearAvatar, setClearAvatar] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const patch = (p: Partial<CharacterCard>): void => {
    setForm((f) => ({ ...f, ...p }));
  };

  const handlePickAvatar = async (): Promise<void> => {
    try {
      const bytes = await pickImage();
      if (bytes === null) return;
      setAvatarBytes(bytes);
      setClearAvatar(false);
      setPreviewUrl(`data:image/png;base64,${bytesToBase64(bytes)}`);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleClearAvatar = (): void => {
    setAvatarBytes(null);
    setPreviewUrl(null);
    setClearAvatar(true);
  };

  const effectiveAvatarPath = clearAvatar ? "" : form.avatarPath;
  const save = async (): Promise<void> => {
    const name = form.name.trim();
    if (name === "") {
      setError(t("characters.panel.nameRequired"));
      return;
    }
    const depth = Number.parseInt(depthValue, 10);
    const depthPrompt =
      depthText.trim() === ""
        ? undefined
        : { depth: Number.isFinite(depth) ? depth : 4, prompt: depthText };
    const now = new Date().toISOString();
    const next: CharacterCard = {
      ...form,
      name,
      tags: splitTags(tagsText),
      alternate_greetings: splitLines(altText),
      character_book: mergeLoreBook(form.character_book, loreText, `${name} 世界观`),
      created_at: form.created_at === "" ? now : form.created_at,
      updated_at: now,
    };
    if (depthPrompt === undefined) delete next.depth_prompt;
    else next.depth_prompt = depthPrompt;
    if (clearAvatar) next.avatarPath = "";
    setBusy(true);
    try {
      await onSave({ card: next, avatarBytes, clearAvatar });
    } catch (err) {
      setError(t("characters.panel.saveFailed", { error: errorMessage(err) }));
      setBusy(false);
    }
  };

  const convert = async (): Promise<void> => {
    const name = form.name.trim();
    if (name === "") {
      setError(t("characters.panel.nameRequired"));
      return;
    }
    try {
      await onConvertToPersona(name, form.description.trim());
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const editorCard = { name: form.name, avatarPath: effectiveAvatarPath };
  const tabs = [
    {
      value: "basic" as const,
      label: t("characters.panel.sectionBasic"),
      id: "char-tab-basic",
      panelId: "char-panel-basic",
    },
    {
      value: "persona" as const,
      label: t("characters.panel.sectionPersona"),
      id: "char-tab-persona",
      panelId: "char-panel-persona",
    },
    {
      value: "dialogue" as const,
      label: t("characters.panel.sectionDialogue"),
      id: "char-tab-dialogue",
      panelId: "char-panel-dialogue",
    },
    {
      value: "advanced" as const,
      label: t("characters.panel.sectionAdvanced"),
      id: "char-tab-advanced",
      panelId: "char-panel-advanced",
    },
  ] as const;

  const footer = (
    <div className={css.editorFooter}>
      <Button
        variant="ghost"
        size="sm"
        data-testid="char-convert-persona"
        onClick={() => {
          void convert();
        }}
      >
        {t("char.convertPersona")}
      </Button>
      <div className={css.spacer} />
      <Button variant="outline" size="sm" data-testid="char-editor-cancel" onClick={onCancel}>
        {t("characters.panel.cancel")}
      </Button>
      <Button
        variant="primary"
        size="sm"
        data-testid="char-editor-save"
        disabled={busy}
        onClick={() => {
          void save();
        }}
      >
        {t("characters.panel.save")}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onCancel}
      title={isNew ? t("characters.panel.editorTitleNew") : t("characters.panel.editorTitleEdit")}
      closeLabel={t("characters.panel.cancel")}
      footer={footer}
    >
      <div className={css.editor} data-testid="character-editor">
        {error !== null && (
          <div className={css.editorError} role="alert" data-testid="char-editor-error">
            {error}
          </div>
        )}
        <SegmentedTabs
          items={tabs}
          value={section}
          onChange={setSection}
          label={t("characters.panel.editorTitleEdit")}
          size="sm"
        />

        {section === "basic" && (
          <div className={css.editorBody} data-testid="char-editor-basic">
            <div className={css.avatarRow}>
              {previewUrl !== null ? (
                <span className={`${css.avatar} ${css.avatarLg}`}>
                  <img src={previewUrl} alt="" className={css.avatarImg} />
                </span>
              ) : (
                <CharacterAvatar card={editorCard} client={client} size="lg" />
              )}
              <div className={css.avatarActions}>
                <div className={css.avatarButtons}>
                  <Button
                    variant="outline"
                    size="sm"
                    data-testid="char-avatar-pick"
                    onClick={() => void handlePickAvatar()}
                  >
                    {t("characters.panel.avatarUpload")}
                  </Button>
                  {(previewUrl !== null || effectiveAvatarPath !== "") && (
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid="char-avatar-clear"
                      onClick={handleClearAvatar}
                    >
                      {t("characters.panel.avatarClear")}
                    </Button>
                  )}
                </div>
                <p className={css.hint}>{t("characters.panel.avatarHint")}</p>
              </div>
            </div>
            <label className={css.field}>
              <span className={css.fieldLabel}>{`${t("char.name")} *`}</span>
              <Input
                data-testid="char-name"
                value={form.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.tags")}</span>
              <Input
                data-testid="char-tags"
                value={tagsText}
                placeholder={t("characters.panel.tagsPlaceholder")}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </label>
            <div className={css.fieldRow}>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t("characters.panel.creatorLabel")}</span>
                <Input
                  data-testid="char-creator"
                  value={form.creator}
                  onChange={(e) => patch({ creator: e.target.value })}
                />
              </label>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t("characters.panel.versionLabel")}</span>
                <Input
                  data-testid="char-version"
                  value={form.character_version}
                  onChange={(e) => patch({ character_version: e.target.value })}
                />
              </label>
            </div>
            <div className={css.tagPreview}>
              {form.specVersion !== "" && (
                <Tag tone="quiet">
                  {form.specVersion === "3"
                    ? t("characters.panel.specV3")
                    : form.specVersion === "2"
                      ? t("characters.panel.specV2")
                      : t("characters.panel.specV1")}
                </Tag>
              )}
              {form.favorite === true && (
                <Tag tone="warning">{t("characters.panel.favoriteBadge")}</Tag>
              )}
            </div>
          </div>
        )}

        {section === "persona" && (
          <div className={css.editorBody} data-testid="char-editor-persona">
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.description")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-description"
                rows={4}
                value={form.description}
                onChange={(e) => patch({ description: e.target.value })}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.personality")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-personality"
                rows={3}
                value={form.personality}
                onChange={(e) => patch({ personality: e.target.value })}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.scenario")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-scenario"
                rows={3}
                value={form.scenario}
                onChange={(e) => patch({ scenario: e.target.value })}
              />
            </label>
          </div>
        )}

        {section === "dialogue" && (
          <div className={css.editorBody} data-testid="char-editor-dialogue">
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.firstMes")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-first-mes"
                rows={4}
                value={form.first_mes}
                onChange={(e) => patch({ first_mes: e.target.value })}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("characters.panel.altGreetings")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-alt-greetings"
                rows={3}
                value={altText}
                onChange={(e) => setAltText(e.target.value)}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.mesExample")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-mes-example"
                rows={4}
                value={form.mes_example}
                onChange={(e) => patch({ mes_example: e.target.value })}
              />
            </label>
          </div>
        )}

        {section === "advanced" && (
          <div className={css.editorBody} data-testid="char-editor-advanced">
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.systemPrompt")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-system-prompt"
                rows={3}
                value={form.system_prompt}
                onChange={(e) => patch({ system_prompt: e.target.value })}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.postHistory")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-post-history"
                rows={3}
                value={form.post_history_instructions}
                onChange={(e) => patch({ post_history_instructions: e.target.value })}
              />
            </label>
            <div className={css.fieldRow}>
              <label className={css.field}>
                <span className={css.fieldLabel}>{t("characters.panel.depthPromptDepth")}</span>
                <Input
                  data-testid="char-depth-depth"
                  type="number"
                  min={0}
                  value={depthValue}
                  onChange={(e) => setDepthValue(e.target.value)}
                />
              </label>
            </div>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.depthPrompt")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-depth-prompt"
                rows={3}
                placeholder={t("characters.panel.depthPromptPlaceholder")}
                value={depthText}
                onChange={(e) => setDepthText(e.target.value)}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("char.loreEmbedded")}</span>
              <textarea
                className={css.textarea}
                data-testid="char-embedded-lore"
                rows={4}
                placeholder={t("characters.panel.embeddedLoreHint")}
                value={loreText}
                onChange={(e) => setLoreText(e.target.value)}
              />
              <span className={css.hint}>{t("characters.panel.embeddedLoreHint")}</span>
            </label>
          </div>
        )}
      </div>
    </Modal>
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

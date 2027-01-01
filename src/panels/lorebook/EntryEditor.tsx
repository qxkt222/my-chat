// panels/lorebook/EntryEditor.tsx — 世界书条目编辑弹窗（字段级合并：未暴露字段原样保留）。
//
// 以打开编辑时的原条目为底 `{...base}`，只覆盖表单暴露的字段：keys / content / constant /
// insertion_order / enabled / case_sensitive / probability / recursive / regex / position。
// keyssecondary / comment / match_whole_words / min_activations / selective / sticky / cooldown
// 等导入字段原样带走（T-109 语义）。禁用条目编辑后仍保持禁用（不强制 enabled=true）。

import { useState, type ReactNode } from "react";
import type { LoreEntry } from "@/types";
import { Button, Checkbox, Input, Modal } from "@/ui/primitives";
import type { LorebookTranslate } from "./i18n";
import css from "./LorebookPanel.module.css";

export interface EntryEditorProps {
  /** 被编辑的原条目；新建时为 undefined。 */
  base: LoreEntry | undefined;
  /** 新建条目时的默认插入顺序（当前条目数）。 */
  defaultOrder: number;
  t: LorebookTranslate;
  onCancel(): void;
  /** 返回组装后的条目（失败由调用方抛出；本组件只负责校验必填项）。 */
  onCommit(entry: LoreEntry): Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function EntryEditor(props: EntryEditorProps): ReactNode {
  const { base, defaultOrder, t, onCancel, onCommit } = props;
  const [keysText, setKeysText] = useState(() => (base?.keys ?? []).join(", "));
  const [content, setContent] = useState(() => base?.content ?? "");
  const [constant, setConstant] = useState(() => base?.constant === true);
  const [enabled, setEnabled] = useState(() => base?.enabled !== false);
  const [orderText, setOrderText] = useState(() => String(base?.insertion_order ?? defaultOrder));
  const [position, setPosition] = useState(() => base?.position ?? "before_char");
  const [caseSensitive, setCaseSensitive] = useState(() => base?.case_sensitive === true);
  const [probabilityText, setProbabilityText] = useState(() => String(base?.probability ?? 100));
  const [recursive, setRecursive] = useState(() => base?.recursive === true);
  const [regex, setRegex] = useState(() => base?.regex === true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const keys = keysText
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (keys.length === 0 && !constant) {
      setError(t("lorebook.panel.entryKeysRequired"));
      return;
    }
    if (content.trim() === "") {
      setError(t("lorebook.panel.entryContentRequired"));
      return;
    }
    const orderParsed = Number.parseInt(orderText, 10);
    const order = Number.isFinite(orderParsed) ? orderParsed : defaultOrder;
    const probParsed = Number.parseFloat(probabilityText);
    const probability = Number.isFinite(probParsed) ? Math.min(100, Math.max(0, probParsed)) : 100;
    const entry: LoreEntry = {
      ...(base ?? {}),
      keys,
      content,
      constant,
      insertion_order: order,
      enabled,
      case_sensitive: caseSensitive,
      probability,
      recursive,
      regex,
      position,
    };
    setBusy(true);
    try {
      await onCommit(entry);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const footer = (
    <div className={css.editorFooter}>
      <Button variant="outline" size="sm" data-testid="entry-cancel" onClick={onCancel}>
        {t("lorebook.panel.cancel")}
      </Button>
      <Button
        variant="primary"
        size="sm"
        data-testid="entry-save"
        disabled={busy}
        onClick={() => {
          void submit();
        }}
      >
        {t("lorebook.panel.save")}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onCancel}
      title={base === undefined ? t("lore.new") : t("lorebook.panel.editEntry")}
      closeLabel={t("lorebook.panel.cancel")}
      footer={footer}
    >
      <div className={css.entryEditor} data-testid="entry-editor">
        {error !== null && (
          <div className={css.editorError} role="alert" data-testid="entry-editor-error">
            {error}
          </div>
        )}
        <label className={css.field}>
          <span className={css.fieldLabel}>{t("lore.keys")}</span>
          <Input
            data-testid="entry-keys"
            value={keysText}
            placeholder={t("lorebook.panel.keysPlaceholder")}
            onChange={(e) => setKeysText(e.target.value)}
          />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t("lore.content")}</span>
          <textarea
            className={css.textarea}
            data-testid="entry-content"
            rows={5}
            placeholder={t("lorebook.panel.contentPlaceholder")}
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
        </label>
        <div className={css.checkRow}>
          <Checkbox
            checked={constant}
            onChange={setConstant}
            label={t("lore.constant")}
            className={css.check}
          />
          <Checkbox
            checked={enabled}
            onChange={setEnabled}
            label={t("lorebook.panel.enabledToggle")}
            className={css.check}
          />
        </div>
        <div className={css.fieldRow}>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("lore.order")}</span>
            <Input
              data-testid="entry-order"
              type="number"
              value={orderText}
              onChange={(e) => setOrderText(e.target.value)}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("lore.position")}</span>
            <select
              className={css.select}
              data-testid="entry-position"
              value={position}
              onChange={(e) => setPosition(e.target.value)}
            >
              <option value="before_char">{t("lore.positionBefore")}</option>
              <option value="after_char">{t("lore.positionAfter")}</option>
            </select>
          </label>
        </div>
        <fieldset className={css.advancedBox}>
          <legend className={css.fieldLabel}>{t("lorebook.panel.advanced")}</legend>
          <div className={css.checkRow}>
            <Checkbox
              checked={caseSensitive}
              onChange={setCaseSensitive}
              label={t("lore.caseSensitive")}
              className={css.check}
            />
            <Checkbox
              checked={recursive}
              onChange={setRecursive}
              label={t("lore.recursive")}
              className={css.check}
            />
            <Checkbox
              checked={regex}
              onChange={setRegex}
              label={t("lore.regex")}
              className={css.check}
            />
          </div>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("lore.probability")}</span>
            <Input
              data-testid="entry-probability"
              type="number"
              min={0}
              max={100}
              value={probabilityText}
              onChange={(e) => setProbabilityText(e.target.value)}
            />
          </label>
        </fieldset>
      </div>
    </Modal>
  );
}

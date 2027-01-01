/* Ported from @deepseek-ai/dsh-client-ui-primitives@0.4.0-rc.2 (MIT, Copyright (c) 2026 DeepSeek) — see src/ui/primitives/LICENSE.
 * Local changes: import specifiers without .ts/.tsx extensions; otherwise verbatim. */
/**
 * Controlled risk acknowledgement dialog shared by product surfaces that
 * must gate a sensitive action behind an explicit checkbox.
 */
import { Button } from "./Button";
import { Checkbox } from "./Checkbox";
import { Modal } from "./Modal";
import css from "./RiskConfirmation.module.css";

export interface RiskConfirmationProps {
  open: boolean;
  title: string;
  description: string;
  acknowledgeLabel: string;
  cancelLabel: string;
  closeLabel: string;
  confirmLabel: string;
  acknowledged: boolean;
  disabled?: boolean;
  onAcknowledgedChange: (acknowledged: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Render one in-page confirmation whose primary action is unavailable until
 * the caller-controlled acknowledgement is checked.
 */
export function RiskConfirmation({
  open,
  title,
  description,
  acknowledgeLabel,
  cancelLabel,
  closeLabel,
  confirmLabel,
  acknowledged,
  disabled = false,
  onAcknowledgedChange,
  onCancel,
  onConfirm,
}: RiskConfirmationProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      tone="warning"
      closeLabel={closeLabel}
      className={css.confirmation ?? ""}
      contentClassName={css.confirmationContent ?? ""}
      footer={
        <>
          <Button variant="outline" className={css.modalAction} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            variant="primary"
            className={css.confirmAction}
            disabled={disabled || !acknowledged}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className={css.description}>{description}</p>
      <Checkbox
        className={css.acknowledgement}
        checked={acknowledged}
        disabled={disabled}
        modalAutofocus
        label={acknowledgeLabel}
        onChange={onAcknowledgedChange}
      />
    </Modal>
  );
}

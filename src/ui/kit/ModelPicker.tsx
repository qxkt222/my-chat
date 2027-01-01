// ui/kit/ModelPicker.tsx — 模型选择器基础版（props 驱动；真实模型列表来自 kernel llm/models，W7-A/W8-G 接线）。

import type { ReactNode } from "react";
import css from "./kit.module.css";

export interface ModelOption {
  id: string;
  label: string;
}

export interface ModelPickerProps {
  models: readonly ModelOption[];
  value: string | null;
  onChange: (modelId: string) => void;
  label: string;
  placeholder: string;
  disabled?: boolean;
  testId?: string;
}

export function ModelPicker(props: ModelPickerProps): ReactNode {
  const { models, value, onChange, label, placeholder, disabled = false, testId } = props;
  return (
    <label className={css.selectLabel}>
      <span>{label}</span>
      <select
        className={css.select}
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.currentTarget.value);
        }}
        data-testid={testId ?? "model-picker"}
      >
        <option value="">{placeholder}</option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </label>
  );
}

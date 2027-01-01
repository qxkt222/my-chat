/* Ported from @deepseek-ai/dsh-client-ui-primitives@0.4.0-rc.2 (MIT, Copyright (c) 2026 DeepSeek) — see src/ui/primitives/LICENSE.
 * Local changes: import specifiers without .ts/.tsx extensions; otherwise verbatim. */
/** Shared props for every product icon component. */
export interface IconProps {
  /** Rendered height in CSS px; stroked geometry retains its Regular or Medium width. */
  size?: number | undefined;
  /** Extra class for layout placement; color rides currentColor.
   * (`| undefined` for exactOptionalPropertyTypes: callers forward their own optional prop.) */
  className?: string | undefined;
}

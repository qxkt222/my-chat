/* Ported from @deepseek-ai/dsh-client-ui-primitives@0.4.0-rc.2 (MIT, Copyright (c) 2026 DeepSeek) — see src/ui/primitives/LICENSE.
 * Local changes: import specifiers without .ts/.tsx extensions; otherwise verbatim. */
/** Shared shortcut keycaps; callers supply the effective platform presentation. */
import css from "./ShortcutKeys.module.css";
import clsx from "clsx";

/**
 * Render one command's keycaps without owning binding defaults or localized copy.
 * @param props - effective key labels, presentation variant and optional interaction styling.
 * @returns unboxed keys by default, or tooltip keycaps with plus-separated combinations grouped together.
 */
export function ShortcutKeys({
  keys,
  variant = "plain",
  className,
}: {
  keys: readonly string[];
  variant?: "plain" | "tooltip";
  className?: string | undefined;
}) {
  return (
    <span
      className={clsx(
        css.keys,
        variant === "tooltip" && css.tooltip,
        variant === "tooltip" && keys.includes("+") && css.joined,
        className
      )}
    >
      {keys.map((key, index) => (
        <kbd key={index} className={key === "+" ? css.separator : css.key}>
          {key}
        </kbd>
      ))}
    </span>
  );
}

// shell/index.ts — 壳公共出口。
export { ShellLayout } from "./ShellLayout";
export type { ShellLayoutProps } from "./ShellLayout";
export {
  SecondaryWindowHost,
  classifyWindowLabel,
  currentWindowLabel,
  detectSecondaryLaunch,
  sanitizeLabelPart,
  GAME_WINDOW_SIZE,
  PIP_WINDOW_SIZE,
} from "./SecondaryWindowHost";
export type {
  SecondaryWindowHostProps,
  SecondaryLaunch,
  SecondaryLaunchKind,
  WindowKind,
} from "./SecondaryWindowHost";
export { CommandPalette } from "./CommandPalette";
export { Topbar } from "./Topbar";
export { Sidebar } from "./Sidebar";
export { SpaceDial } from "./SpaceDial";
export { Inspector } from "./Inspector";
export { StatusBar } from "./StatusBar";
export { NowPlayingBar } from "./NowPlayingBar";
export { KernelPill } from "./KernelPill";
export {
  useShellStore,
  resetShellStoreForTests,
  ACCENT_PRESETS,
  THEME_PREFERENCES,
  MAX_PINNED,
  MAX_RECENT,
  MAX_NOTIFICATIONS,
  MAX_TOASTS,
} from "./state/shellStore";
export type {
  ShellState,
  ThemePreference,
  AccentPreset,
  PaletteOpenMode,
  InspectorSlot,
  StatusBarItem,
  NowPlayingState,
  NotificationItem,
  ToastItem,
  ToastKind,
  ToastOptions,
  ConfirmRequest,
} from "./state/shellStore";
export {
  useGlobalKeymap,
  dispatchShellBinding,
  dispatchPanelNew,
  cycleThemePreference,
  PANEL_NEW_EVENT,
} from "./useGlobalKeymap";
export type { PanelNewEventDetail } from "./useGlobalKeymap";
export {
  paletteRegistry,
  createPaletteRegistry,
  paletteItemMatches,
  selectProviders,
} from "./paletteRegistry";
export type {
  PaletteItem,
  PaletteProvider,
  PaletteSection,
  PaletteRegistry,
  ProviderQueryContext,
} from "./paletteRegistry";
export {
  ensureBuiltinPaletteProviders,
  resetBuiltinPaletteProvidersForTests,
  SETTINGS_PALETTE_PAGES,
} from "./paletteBuiltin";
export type { SettingsPalettePage } from "./paletteBuiltin";
export {
  referenceRegistry,
  createReferenceRegistry,
  registerReferenceSource,
  clearReferenceSourcesForTests,
} from "./paletteReferences";
export type {
  PaletteReference,
  ReferenceKind,
  ReferenceRegistry,
  ReferenceSource,
} from "./paletteReferences";
export {
  uiServices,
  bindUiNavigate,
  registerNowPlayingControls,
  dispatchNowPlayingAction,
  hasNowPlayingControl,
} from "./ui-services";
export type { UiServices, NavigateFn, NowPlayingAction, NowPlayingControls } from "./ui-services";
export { resolveCurrentRoute } from "./route";
export {
  loadShellPrefs,
  saveShellPref,
  loadKeymapOverrides,
  saveKeymapOverrides,
  clearKeymapOverride,
  readSpaceTonePref,
  accentFromHue,
  SHELL_PREF_KEYS,
} from "./prefs";
export type { ShellPrefsSnapshot, StorageLike } from "./prefs";
export {
  DEFAULT_KEYBINDINGS,
  PANEL_SHORTCUTS,
  SHELL_KEYBINDINGS,
  describeBindings,
  editKeymapOverride,
  effectiveBindings,
  findKeymapConflicts,
  isValidCombo,
  normalizeCombo,
  resolveKeyAction,
} from "./keymap";
export type {
  KeyBinding,
  KeyEventLike,
  KeymapAction,
  KeymapConflict,
  KeymapEditResult,
  KeymapOverrides,
} from "./keymap";
export {
  currentKeymap,
  currentKeymapConflicts,
  getKeymapOverrides,
  resetAllKeymapOverrides,
  resetKeymapBinding,
  setKeymapBinding,
} from "./keymapActions";
export {
  ACCENT_PRESET_LIST,
  THEME_PREFERENCE_LIST,
  applyAccent,
  applySpace,
  applyTheme,
  isAccentPreset,
  isThemePreference,
  resolveTheme,
} from "./domTheme";
export { createThemeApplier } from "./theme";
export type { ThemeSyncPrefs } from "./theme";
export { applyShellDocument, useShellDocumentSync } from "./useShellDocumentSync";
export {
  groupBySection,
  parsePaletteQuery,
  rankPaletteItems,
  scorePaletteItem,
} from "@/app/command-palette";

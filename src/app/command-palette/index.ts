// app/command-palette/index.ts — 命令面板纯逻辑出口（W7-A）。壳组件在 src/shell/CommandPalette.tsx。
export {
  isPalettePrefix,
  paletteModeForPrefix,
  parsePaletteQuery,
  shouldAutoSpaceAfterPrefix,
} from "./parseQuery";
export type { PalettePrefix, ParsedPaletteQuery } from "./parseQuery";
export { groupBySection, rankPaletteItems, scorePaletteItem } from "./rank";
export type { RankOptions, RankablePaletteItem, RankSection } from "./rank";

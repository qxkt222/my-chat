// lib/ops-meta.ts — 可选组件元数据（docs/ops-update-contract.md §2.2）
//
// 单一事实来源：组件 id 列表与 Rust 侧 commands/ops.rs 的 components_status /
// install_component 校验保持同序同值；默认下载地址照抄 scripts/fetch-runtimes.mjs
// 当前使用的源，OCR 语言包 sha256 为仓库内当前 chi_sim.traineddata.gz 的实测值。

export const COMPONENT_IDS = ["llama", "sdcpp", "whisper", "ocr-data"] as const;

export type ComponentId = (typeof COMPONENT_IDS)[number];

export interface OpsComponentMeta {
  id: ComponentId;
  nameKey: string;
  descKey: string;
  /** 组件默认下载地址；空串表示需用户自行填写（如 whisper 暂无固定源）。 */
  defaultUrl: string;
  /** 默认下载地址对应的 sha256（小写 hex）；空串表示不校验/未提供。 */
  defaultSha256: string;
}

/**
 * OCR 中文语言包默认 sha256：src/public/tessdata/chi_sim.traineddata.gz 的实测值
 * （与 Rust 侧 DEFAULT_OCR_DATA_SHA256 / scripts/fetch-runtimes.mjs 的 chiSim 源对应）。
 */
export const OCR_DATA_DEFAULT_SHA256 =
  "59388039851e4d1293d729c183fd8c1fa9bbbb959eed996e945024671e68c1d6";

export const OPS_COMPONENTS: OpsComponentMeta[] = [
  {
    id: "llama",
    nameKey: "performance.component.llama.name",
    descKey: "performance.component.llama.desc",
    defaultUrl:
      "https://github.com/ggml-org/llama.cpp/releases/download/b12600/llama-b12600-bin-win-cpu-x64.zip",
    defaultSha256: "",
  },
  {
    id: "sdcpp",
    nameKey: "performance.component.sdcpp.name",
    descKey: "performance.component.sdcpp.desc",
    defaultUrl:
      "https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1106-532d2c1/sd-master-532d2c1-bin-win-cpu-x64.zip",
    defaultSha256: "",
  },
  {
    id: "whisper",
    nameKey: "performance.component.whisper.name",
    descKey: "performance.component.whisper.desc",
    defaultUrl: "",
    defaultSha256: "",
  },
  {
    id: "ocr-data",
    nameKey: "performance.component.ocr-data.name",
    descKey: "performance.component.ocr-data.desc",
    defaultUrl: "https://tessdata.projectnaptha.com/4.0.0/chi_sim.traineddata.gz",
    defaultSha256: OCR_DATA_DEFAULT_SHA256,
  },
];

export function isComponentId(v: string): v is ComponentId {
  return COMPONENT_IDS.some((id) => id === v);
}

// kernel/remote/types.ts — 远程方法描述类型与命名空间工具（registry.ts 的配套类型）。
// 仅类型与纯函数；不依赖 React/Tauri。

import type { JsonObject, JsonValue } from "../types";
import { KERNEL_NAMESPACES, type KernelNamespace } from "./registry";

export type { KernelNamespace };

/** 一条线协议方法描述（与 REMOTE_METHODS 元素同构）。 */
export interface RemoteMethodDescriptor {
  readonly ns: string;
  readonly method: string;
  /** 线协议 wire 参数名（Host 方法形参名，顺序敏感）。 */
  readonly args: readonly string[];
  /** 是否走 WS mux 的流方法。 */
  readonly stream?: boolean;
}

/** 把逻辑参数对象按 wire 参数名列表投影为 `payload.args`（缺失的 wire 参数不写入）。 */
export function projectWireArgs(
  descriptor: Pick<RemoteMethodDescriptor, "args">,
  logical: JsonObject
): JsonObject {
  const out: JsonObject = {};
  for (const name of descriptor.args) {
    const value: JsonValue | undefined = logical[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export function isKnownNamespace(ns: string): ns is KernelNamespace {
  return (KERNEL_NAMESPACES as readonly string[]).includes(ns);
}

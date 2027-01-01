// kernel/index.ts — src/kernel 公共出口（app 只从这里取内核能力）。

export { createKernelRuntime, createKernelClient } from "./client";
export type { KernelRuntime, KernelRuntimeDeps, KernelClientDeps } from "./client";
export {
  KERNEL_COMMANDS,
  KERNEL_STATUS_EVENT,
  KERNEL_AUTH_FAILED_EVENT,
  KERNEL_STATE_TRANSITIONS,
  INITIAL_KERNEL_INFO,
  canTransitionKernelState,
  createKernelGateway,
  normalizeKernelInfo,
} from "./gateway";
export type { KernelGateway, KernelGatewayDeps } from "./gateway";
export { Mux, backoffDelay, toMuxUrl, DEFAULT_BACKOFF } from "./mux";
export type { MuxState, MuxStream, MuxSocketLike, MuxOptions, MuxBackoff, MuxTimers } from "./mux";
export {
  buildRpcRequest,
  newRpcId,
  parseMultipartResponse,
  parseRpcResponse,
  rpcCall,
  rpcEndpoint,
  rpcValue,
} from "./rpc";
export { collectStream, streamOverMux } from "./streams";
export {
  DEGRADED_LATENCY_MS,
  canTransitionConn,
  connStateFromKernelState,
  deriveKernelStatus,
} from "./status";
export { createEventHub, decodeRemoteEventFrame, respondRemoteEvent } from "./events";
export type { KernelEventHub } from "./events";
export { narrowKernelClient, parseKernelCapabilities, assertKernelAllowed } from "./narrow";
export {
  REMOTE_METHODS,
  MYCHAT_NAMESPACES,
  DSH_NAMESPACES,
  KERNEL_NAMESPACES,
  READ_METHOD_PREFIXES,
  getRemoteMethod,
  isKernelNamespace,
  isReadOnlyMethod,
} from "./remote/registry";
export { projectWireArgs, isKnownNamespace } from "./remote/types";
export {
  KERNEL_LOCAL_CODES,
  KernelRpcError,
  KernelAccessDeniedError,
  isJsonObject,
  isJsonValue,
} from "./types";
export type {
  JsonObject,
  JsonValue,
  JsonPrimitive,
  KernelState,
  KernelInfo,
  KernelConnState,
  KernelStatus,
  KernelClient,
  KernelEvent,
  RpcResult,
  RpcOk,
  RpcFail,
  RpcFailureError,
  RpcRequestEnvelope,
  RpcResponseEnvelope,
  RpcAttachment,
  RpcCallResult,
  RpcCallOptions,
  RemoteEventFrame,
  RemoteEventResultPayload,
  MuxClientFrame,
  MuxServerFrame,
} from "./types";

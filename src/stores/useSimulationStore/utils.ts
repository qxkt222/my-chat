// stores/useSimulationStore/utils.ts — id/时间戳薄封装（从 useSimulationStore.ts 拆出）
export function uuid(): string {
  return crypto.randomUUID();
}
export function nowISO(): string {
  return new Date().toISOString();
}

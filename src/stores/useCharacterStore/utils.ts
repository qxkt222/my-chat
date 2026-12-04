// stores/useCharacterStore/utils.ts — id/时间戳薄封装（从 useCharacterStore.ts 拆出）
export function nowISO(): string {
  return new Date().toISOString();
}
export function uuid(): string {
  return crypto.randomUUID();
}

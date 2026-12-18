// components/chat/conv-projects.ts — 会话「项目」分组的本地持久化。
//
// 为什么放在前端 localStorage：后端目前没有 project 表/命令，而三段式列表
// 的「项目分组」需要先能落地。这里只做「会话 → 项目名」的映射；迁移到后端
// 时替换 load/save 两个函数即可，列表渲染不需要改。
//
// 纯函数（assignProject/projectNames）不碰 storage，方便单测。

/** convId → 项目名。项目本身没有独立 id，名字即身份。 */
export type ProjectMap = Record<string, string>;

const PROJECTS_KEY = "chat_projects";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 读取映射；坏 JSON/陌生结构一律按空处理，不让一条脏数据毁掉整个列表。 */
export function loadProjectMap(): ProjectMap {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const map: ProjectMap = {};
    for (const [convId, name] of Object.entries(parsed)) {
      if (typeof name === "string" && name.trim()) map[convId] = name.trim();
    }
    return map;
  } catch {
    /* localStorage 不可用 / JSON 损坏：按「没有项目」处理 */
    return {};
  }
}

export function saveProjectMap(map: ProjectMap): void {
  try {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(map));
  } catch {
    /* 隐私模式等：仅失去跨重启记忆，本次会话内仍然生效 */
  }
}

/** 把会话归入项目；name 为空 = 移出项目。返回新映射（不可变）。 */
export function assignProject(map: ProjectMap, convId: string, name: string): ProjectMap {
  const next: ProjectMap = { ...map };
  const trimmed = name.trim();
  if (trimmed) next[convId] = trimmed;
  else delete next[convId];
  saveProjectMap(next);
  return next;
}

/** 所有项目名（去重 + 按中文排序），用于稳定渲染分组顺序。 */
export function projectNames(map: ProjectMap): string[] {
  return [...new Set(Object.values(map))].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

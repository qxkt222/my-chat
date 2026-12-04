// ── Knowledge Base ───────────────────────────────────────
export interface KnowledgeBase {
  id: string;
  name: string;
  description: string;
  created_at: string;
  /** 知识源元数据(认证/新鲜度徽标):source_type(文档/网页/导入)、verified(已验证)、source_url */
  meta?: { source_type?: string; verified?: boolean; source_url?: string };
}

export interface KnowledgeFile {
  name: string;
  content: string;
}

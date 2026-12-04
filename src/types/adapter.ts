// ── Adapter / Provider ───────────────────────────────────
export type AdapterMode = "simple" | "medium" | "advanced";

export interface ApiTemplate {
  id: string;
  name: string;
  mode: AdapterMode;
  api_url: string;
  api_key_encrypted?: string;

  // Request config
  request_method: "POST" | "GET";
  request_headers: Record<string, string>;
  request_body_template: string;

  // SSE config
  sse_enabled: boolean;
  sse_data_prefix: string;
  sse_done_marker: string;
  sse_content_path: string;

  // Response config
  response_content_path: string;

  // Metadata
  category: string;
  is_preset: boolean;
  created_at: string;
  updated_at: string;
}

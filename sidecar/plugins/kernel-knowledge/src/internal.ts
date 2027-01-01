/**
 * `@mychat/kernel-knowledge/internal` — pure-function test/diagnostic entry (lib/internal.js). Bundles only
 * the dependency-free modules (keys / chunking / embedding math / retrieval engine / injection renderer),
 * so unit tests can import it without the assembled kernel's node_modules.
 */
export { k, docIdFor, convKbKey } from './keys'
export { MAX_CHUNK_SIZE, clampChunkParams, chunkText } from './chunk'
export {
  KEYWORD_EMBEDDING_DIM,
  DEFAULT_OPENAI_EMBED_MODEL,
  DEFAULT_OPENAI_EMBED_BASE_URL,
  hashStringMod256,
  keywordEmbed,
  encodeEmbeddingBytes,
  decodeEmbeddingBytes,
  encodeStoredEmbedding,
  decodeStoredEmbedding,
  cosineSimilarity,
  normalizeProviderName,
  expectedEmbeddingDim,
  embeddingsEndpoint,
  parseEmbeddingResponse,
  requestOpenAiEmbedding,
  embedText,
} from './embed'
export type { StoredEmbedding, EmbedRequestConfig, EmbedResult, OpenAiEmbedOptions } from './embed'
export {
  BM25_K1,
  BM25_B,
  RRF_K,
  RRF_PERFECT,
  TOKEN_CACHE_MAX,
  isCjkCodePoint,
  tokenize,
  contentHash,
  clearTokenCache,
  keywordSearch,
  effectiveEmbeddingDim,
  effectiveEmbeddingProvider,
  rankVector,
  rrfFuse,
  normalizeMode,
  scoreKindOf,
  normalizeScores,
  rankChunks,
} from './engine'
export type { EngineChunk, Ranked, SearchMode, SearchResult } from './engine'
export {
  KNOWLEDGE_INJECTION_MAX_BYTES,
  INJECTION_SOURCE_KIND,
  INJECTION_SECTION_NAME,
  INJECTION_RECORD_TYPE,
  utf8ByteLength,
  truncateUtf8,
  renderKnowledgeContext,
  extractUserQuery,
  buildInjectionRecord,
} from './inject'

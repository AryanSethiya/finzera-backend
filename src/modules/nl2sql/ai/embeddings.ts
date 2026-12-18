/**
 * Embeddings Client
 *
 * Provides embedding generation for NL2SQL semantic search.
 * Prefer Ollama (nomic-embed-text, 768-d) when LLM_PROVIDER=ollama;
 * otherwise Gemini gemini-embedding-001 (typically 3072-d — keep dims in sync).
 */

import { OpenAIEmbeddings } from '@langchain/openai';
import { GoogleGenerativeAIEmbeddings } from '@langchain/google-genai';
import { TaskType } from '@google/generative-ai';
import { config } from '../../../config/index.js';
import { logger } from '../../../utils/logger.js';

type EmbeddingsBackend = {
  embedQuery: (text: string) => Promise<number[]>;
  embedDocuments: (texts: string[]) => Promise<number[][]>;
};

class EmbeddingsClient {
  private client: EmbeddingsBackend | null = null;
  private initialized = false;
  private useFallback = true;
  private readonly dimensions: number;

  constructor() {
    this.dimensions = config.embeddings.dimensions;
    this.init();
  }

  private async init(): Promise<void> {
    try {
      if (config.llm.provider === 'ollama') {
        this.client = new OpenAIEmbeddings({
          apiKey: 'ollama',
          model: config.ollama.embedModel,
          configuration: {
            baseURL: `${config.ollama.baseUrl.replace(/\/$/, '')}/v1`,
          },
        });
        this.initialized = true;
        this.useFallback = false;
        logger.info(
          { provider: 'ollama', model: config.ollama.embedModel, dimensions: this.dimensions },
          'Ollama embeddings initialized'
        );
        return;
      }

      if (!config.gemini.apiKey) {
        logger.warn('Gemini API key not configured - using fallback embeddings');
        this.useFallback = true;
        return;
      }

      this.client = new GoogleGenerativeAIEmbeddings({
        apiKey: config.gemini.apiKey,
        modelName: 'models/gemini-embedding-001',
        taskType: TaskType.RETRIEVAL_QUERY,
      });
      this.initialized = true;
      this.useFallback = false;
      logger.info({ model: 'models/gemini-embedding-001' }, 'Gemini embeddings initialized');
    } catch (error) {
      logger.error({ error }, 'Failed to initialize embeddings');
      this.useFallback = true;
    }
  }

  async embedQuery(text: string): Promise<number[]> {
    if (this.useFallback || !this.client) {
      return this.fallbackEmbed(text);
    }

    try {
      const embedding = await this.client.embedQuery(text);
      return this.ensureDimensions(embedding);
    } catch (error) {
      logger.warn({ error }, 'embedQuery failed, using fallback');
      return this.fallbackEmbed(text);
    }
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (this.useFallback || !this.client) {
      return Promise.all(texts.map((t) => this.fallbackEmbed(t)));
    }

    try {
      const embeddings = await this.client.embedDocuments(texts);
      return embeddings.map((e) => this.ensureDimensions(e));
    } catch (error) {
      logger.warn({ error }, 'embedDocuments failed, using fallback');
      return Promise.all(texts.map((t) => this.fallbackEmbed(t)));
    }
  }

  private ensureDimensions(embedding: number[]): number[] {
    if (embedding.length === this.dimensions) {
      return embedding;
    }
    if (embedding.length > this.dimensions) {
      return embedding.slice(0, this.dimensions);
    }
    return [...embedding, ...new Array(this.dimensions - embedding.length).fill(0)];
  }

  private async fallbackEmbed(text: string): Promise<number[]> {
    const dim = this.dimensions;
    const embedding = new Array(dim).fill(0);

    for (let i = 0; i < text.length; i++) {
      const charCode = text.charCodeAt(i);
      embedding[i % dim] += ((charCode * (i + 1)) % 1000) / 1000;
    }

    const magnitude = Math.sqrt(embedding.reduce((sum, val) => sum + val * val, 0));
    if (magnitude > 0) {
      for (let i = 0; i < dim; i++) {
        embedding[i] /= magnitude;
      }
    }

    return embedding;
  }

  isUsingFallback(): boolean {
    return this.useFallback;
  }

  isInitialized(): boolean {
    return this.initialized && !this.useFallback;
  }
}

export const embeddings = new EmbeddingsClient();
export { EmbeddingsClient };

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error('Vector dimensions must match');
  }

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function findTopKSimilar(
  queryEmbedding: number[],
  candidates: { embedding: number[]; metadata?: Record<string, unknown> }[],
  topK: number = 5
): Array<{ similarity: number; metadata?: Record<string, unknown> }> {
  const scored = candidates.map((candidate) => ({
    similarity: cosineSimilarity(queryEmbedding, candidate.embedding),
    metadata: candidate.metadata,
  }));

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, topK);
}

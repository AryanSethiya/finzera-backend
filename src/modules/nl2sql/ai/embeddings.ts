/**
 * Embeddings Client
 * 
 * Provides embedding generation for NL2SQL semantic search using Google Gemini API.
 */

import { GoogleGenerativeAIEmbeddings } from '@langchain/google-genai';
import { TaskType } from '@google/generative-ai';
import { config } from '../../../config/index.js';
import { logger } from '../../../utils/logger.js';

class EmbeddingsClient {
  private client: GoogleGenerativeAIEmbeddings | null = null;
  private initialized = false;
  private useFallback = true;

  constructor() {
    this.init();
  }

  private async init(): Promise<void> {
    if (!config.gemini.apiKey) {
      logger.warn('Gemini API key not configured - using fallback embeddings');
      this.useFallback = true;
      return;
    }

    try {
      this.client = new GoogleGenerativeAIEmbeddings({
        apiKey: config.gemini.apiKey,
        modelName: 'models/gemini-embedding-001',
        taskType: TaskType.RETRIEVAL_QUERY,
      });
      this.initialized = true;
      this.useFallback = false;
      logger.info({ model: 'models/gemini-embedding-001' }, 'Gemini embeddings initialized');
    } catch (error) {
      logger.error({ error }, 'Failed to initialize Gemini embeddings');
      this.useFallback = true;
    }
  }

  /**
   * Generate embedding for a single text
   */
  async embedQuery(text: string): Promise<number[]> {
    if (this.useFallback || !this.client) {
      return this.fallbackEmbed(text);
    }

    try {
      return await this.client.embedQuery(text);
    } catch (error) {
      logger.warn({ error }, 'Gemini embedQuery failed, using fallback');
      return this.fallbackEmbed(text);
    }
  }

  /**
   * Generate embeddings for multiple texts (batch)
   */
  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (this.useFallback || !this.client) {
      return Promise.all(texts.map(t => this.fallbackEmbed(t)));
    }

    try {
      return await this.client.embedDocuments(texts);
    } catch (error) {
      logger.warn({ error }, 'Gemini embedDocuments failed, using fallback');
      return Promise.all(texts.map(t => this.fallbackEmbed(t)));
    }
  }

  /**
   * Fallback embedding using simple hash-based approach
   * This is NOT semantically meaningful but allows development without API
   */
  private async fallbackEmbed(text: string): Promise<number[]> {
    const embedding = new Array(768).fill(0);

    for (let i = 0; i < text.length; i++) {
      const charCode = text.charCodeAt(i);
      embedding[i % 768] += (charCode * (i + 1)) % 1000 / 1000;
    }

    // Normalize
    const magnitude = Math.sqrt(embedding.reduce((sum, val) => sum + val * val, 0));
    if (magnitude > 0) {
      for (let i = 0; i < 768; i++) {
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

// Singleton instance
export const embeddings = new EmbeddingsClient();
export { EmbeddingsClient };

/**
 * Utility: Compute cosine similarity between two vectors
 */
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

/**
 * Utility: Find top-k most similar vectors
 */
export function findTopKSimilar(
  queryEmbedding: number[],
  candidates: { embedding: number[]; metadata?: Record<string, unknown> }[],
  topK: number = 5
): Array<{ similarity: number; metadata?: Record<string, unknown> }> {
  const scored = candidates.map(candidate => ({
    similarity: cosineSimilarity(queryEmbedding, candidate.embedding),
    metadata: candidate.metadata,
  }));

  // Sort by similarity descending
  scored.sort((a, b) => b.similarity - a.similarity);

  // Return top-k
  return scored.slice(0, topK);
}

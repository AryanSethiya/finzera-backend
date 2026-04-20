/**
 * LangChain Configuration with LangSmith Tracing
 *
 * LangSmith provides:
 * - Trace visualization for LLM calls
 * - Prompt versioning and comparison
 * - Latency and token usage analytics
 * - Error tracking and debugging
 */

import { config } from '../../../config/index.js';
import { logger } from '../../../utils/logger.js';

// Initialize LangSmith tracing
if (config.langchain.apiKey && config.langchain.tracingV2) {
  logger.info({ project: config.langchain.project }, 'LangSmith tracing enabled');
} else {
  logger.info('LangSmith tracing disabled - set LANGCHAIN_API_KEY and LANGCHAIN_TRACING_V2=true to enable');
}

/**
 * Get LangSmith run tags for categorization
 */
export function getLangSmithTags(workspaceId: string, userId: string): string[] {
  return [
    'nl2sql',
    `workspace:${workspaceId}`,
    `user:${userId}`,
    config.app.nodeEnv,
  ];
}

/**
 * Get LangSmith metadata for a run
 */
export function getLangSmithMetadata(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    environment: config.app.nodeEnv,
    model: config.anthropic.model,
    maxTokens: config.anthropic.maxTokens,
    ...extra,
  };
}

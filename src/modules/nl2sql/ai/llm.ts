/**
 * Shared chat-model factory for NL2SQL.
 * Supports Ollama (local) and Gemini (cloud) via LLM_PROVIDER.
 */

import { ChatOpenAI } from '@langchain/openai';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';

export function createChatModel(temperature = 0): BaseChatModel {
  if (config.llm.provider === 'ollama') {
    logger.info(
      { provider: 'ollama', model: config.ollama.chatModel, baseUrl: config.ollama.baseUrl },
      'NL2SQL chat model: Ollama'
    );
    return new ChatOpenAI({
      apiKey: 'ollama',
      model: config.ollama.chatModel,
      temperature,
      configuration: {
        baseURL: `${config.ollama.baseUrl.replace(/\/$/, '')}/v1`,
      },
    });
  }

  if (!config.gemini.apiKey) {
    throw new Error('GEMINI_API_KEY is required when LLM_PROVIDER=gemini');
  }

  logger.info({ provider: 'gemini', model: config.gemini.model }, 'NL2SQL chat model: Gemini');
  return new ChatGoogleGenerativeAI({
    apiKey: config.gemini.apiKey,
    model: config.gemini.model,
    temperature,
  });
}

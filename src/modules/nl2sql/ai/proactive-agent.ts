/**
 * Proactive Suggestions Agent for NL2SQL
 * 
 * Generates "Next Best Questions" based on the user's current query,
 * the retrieved data, and conversation history.
 */

import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { PromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';

export interface ProactiveContext {
  suggestions: string[];
}

export class ProactiveAgent {
  private llm: ChatGoogleGenerativeAI;

  constructor() {
    this.llm = new ChatGoogleGenerativeAI({
      apiKey: config.gemini.apiKey,
      model: config.gemini.model,
      temperature: 0.4, // Slightly higher for variety in suggestions
    });
  }

  /**
   * Generate 2-3 follow-up questions for the user
   */
  async generateSuggestions(
    query: string,
    dataSummary: string,
    historyContext: string
  ): Promise<string[]> {
    const prompt = PromptTemplate.fromTemplate(`
      You are a proactive financial coach. Given the user's last query and the data found, 
      suggest 2-3 short, highly relevant follow-up questions they might want to ask.

      User Last Query: "{query}"
      Data Summary: "{dataSummary}"
      Conversation History: "{historyContext}"

      ## Guidelines:
      - Suggestions should be conversational and helpful.
      - Aim for variety: if they asked for a total, suggest a breakdown or a comparison.
      - Keep them short (under 10 words each).
      - Do NOT suggest things the user just asked.

      Return ONLY a JSON array of strings:
      ["Question 1", "Question 2"]
    `);

    const chain = prompt.pipe(this.llm).pipe(new StringOutputParser());

    try {
      const response = await chain.invoke({
        query,
        dataSummary,
        historyContext
      });

      const cleanJson = response.replace(/```json\n?|```/g, '').trim();
      const suggestions = JSON.parse(cleanJson);
      
      return Array.isArray(suggestions) ? suggestions.slice(0, 3) : [];
    } catch (error) {
      logger.error({ error, query }, 'Proactive suggestion generation failed');
      return [
        "Show me a breakdown by category",
        "Compare this to last month",
        "What are my top transactions?"
      ]; // Safe static fallbacks
    }
  }
}

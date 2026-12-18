/**
 * Analyst Insight Agent for NL2SQL
 * 
 * Translates raw data results into human-readable financial insights
 * using Google Gemini Pro.
 */

import { PromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { logger } from '@utils/logger.js';
import { createChatModel } from './llm.js';

export interface AnalystInsight {
  answer: string;
  insight?: string;
  recommendation?: string;
  visualization?: {
    type: 'bar' | 'line' | 'pie' | 'table' | 'metric';
    config: Record<string, unknown>;
  };
}

export class AnalystAgent {
  private llm: BaseChatModel;

  constructor() {
    this.llm = createChatModel(0.2);
  }

  /**
   * Summarize data results into a financial insight
   */
  async generateInsight(
    query: string,
    data: Record<string, unknown>[],
    sql: string,
    _workspaceId: string
  ): Promise<AnalystInsight> {
    const prompt = PromptTemplate.fromTemplate(`
      You are a Senior Financial Analyst for Finzera.
      Your task is to analyze the raw data from a database query and provide a professional, 
      insightful answer to the user's question.

      User Query: "{query}"
      Executed SQL: "{sql}"
      Raw Data Results: {dataJson}

      ## Guidelines
      - Be direct and concise.
      - If it's a "how much" question, start with the amount.
      - If there are trends (e.g., spending increasing), point them out.
      - Suggest a visualization type (bar, line, pie, table, or metric) that would best fit this data.
      - If the data is empty, explain that no records were found.

      Output JSON format:
      {{
        "answer": "Primary direct answer",
        "insight": "Deeper analysis or trend observation",
        "recommendation": "Suggest next action based on data",
        "visualization": {{
          "type": "bar",
          "config": {{ "xAxis": "category", "yAxis": "total" }}
        }}
      }}
    `);

    const chain = prompt.pipe(this.llm).pipe(new StringOutputParser());

    try {
      const response = await chain.invoke({
        query,
        sql,
        dataJson: JSON.stringify(data.slice(0, 50))
      });

      const cleanJson = response.replace(/```json\n?|```/g, '').trim();
      
      try {
        const parsed = JSON.parse(cleanJson);
        return parsed as AnalystInsight;
      } catch (parseError) {
        return {
          answer: response.substring(0, 500),
          visualization: { type: 'table', config: {} }
        };
      }
    } catch (error) {
      logger.error({ error, query }, 'Analyst insight generation failed');
      return {
        answer: "I retrieved the data, but I'm having trouble analyzing it right now.",
        visualization: { type: 'table', config: {} }
      };
    }
  }
}

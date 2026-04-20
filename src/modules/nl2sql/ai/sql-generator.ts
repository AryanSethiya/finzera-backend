/**
 * SQL Generator for NL2SQL
 *
 * Generates PostgreSQL queries from natural language using Google Gemini Pro.
 * Integrated with LangSmith for tracing and observability.
 */

import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { ExampleRetriever } from './example-retriever.js';
import { SchemaRetriever } from './schema-retriever.js';
import { ConversationStore } from '../conversation/conversation-store.js';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';
import { LangChainTracer } from '@langchain/core/tracers/tracer_langchain';
import { SQLGenerationError } from './errors.js';

export interface SQLGenerationInput {
  query: string;
  workspaceId: string;
  userId: string;
  traceId: string;
  errorHint?: string;
  previousSql?: string;
}

export interface SQLGenerationOutput {
  sql: string;
  explanation: string;
  confidence: number;
  tablesUsed: string[];
  tokenCount: number;
}

interface LLMResponse {
  sql: string;
  explanation: string;
  confidence?: number;
  tablesUsed?: string[];
}

export class SQLGenerator {
  private llm: ChatGoogleGenerativeAI;
  private exampleRetriever: ExampleRetriever;
  private schemaRetriever: SchemaRetriever;
  private conversationStore: ConversationStore;
  private tracer: LangChainTracer | null = null;

  constructor() {
    this.llm = new ChatGoogleGenerativeAI({
      apiKey: config.gemini.apiKey,
      model: config.gemini.model,
      temperature: 0,
    });
    this.exampleRetriever = new ExampleRetriever();
    this.schemaRetriever = new SchemaRetriever();
    this.conversationStore = new ConversationStore();

    // Initialize LangSmith tracer if configured
    if (config.langchain.apiKey && config.langchain.tracingV2) {
      this.tracer = new LangChainTracer({
        projectName: config.langchain.project,
      });
      logger.info({ project: config.langchain.project }, 'LangSmith tracer initialized for SQL generator');
    }
  }

  /**
   * Generate SQL from natural language query
   */
  async generate(input: SQLGenerationInput): Promise<SQLGenerationOutput> {
    const { query, workspaceId, userId, traceId } = input;

    try {
      const prompt = await this.buildPrompt(query, workspaceId, userId, input.errorHint, input.previousSql);

      // Build chain with optional LangSmith tracing
      const chain = this.llm.pipe(new StringOutputParser());
      const config = this.tracer ? { callbacks: [this.tracer] } : {};

      const startTime = Date.now();
      const response = await chain.invoke(prompt, config);
      const latencyMs = Date.now() - startTime;

      // Clean markdown and parse JSON
      const cleanJson = response.replace(/```json\n?|```/g, '').trim();
      const parsed = JSON.parse(cleanJson) as LLMResponse;

      // Log to LangSmith if configured
      if (this.tracer) {
        this.logToLangSmith(traceId, { query, sql: parsed.sql, latencyMs, tokenCount: this.estimateTokens(prompt + response) });
      }

      return {
        sql: parsed.sql,
        explanation: parsed.explanation,
        confidence: parsed.confidence || 0.8,
        tablesUsed: parsed.tablesUsed || [],
        tokenCount: this.estimateTokens(prompt + response),
      };
    } catch (error) {
      if (error instanceof Error && error.message.includes('timeout')) {
        throw new SQLGenerationError('AI generation timed out. Please try again.');
      }
      logger.error({ traceId, workspaceId, error }, 'SQL generation failed');
      throw new SQLGenerationError(
        error instanceof Error ? error.message : 'Unknown SQL generation error',
        { traceId, workspaceId }
      );
    }
  }

  /**
   * Log generation event to LangSmith
   */
  private async logToLangSmith(traceId: string, data: { query: string; sql: string; latencyMs: number; tokenCount: number }): Promise<void> {
    // Note: LangSmith tracing is handled automatically by the tracer callback
    // This method is for additional custom logging if needed
    logger.debug({ traceId, latencyMs: data.latencyMs, tokenCount: data.tokenCount }, 'SQL generation logged to LangSmith');
  }

  /**
   * Build the complete prompt for SQL generation
   */
  private async buildPrompt(
    query: string,
    workspaceId: string,
    userId: string,
    errorHint?: string,
    previousSql?: string
  ): Promise<string> {
    const sections: string[] = [];

    // System prompt
    sections.push(`You are an expert SQL generator for a financial analytics platform.
Convert the user's natural language query into a PostgreSQL query.

## Context Awareness (Multi-turn)
If the user's query is a follow-up (e.g., "What about this month?", "Show me more"), use the ## Previous Conversation history to understand the intent. 
Always generate a standalone SQL query that includes all necessary filters from previous turns if they still apply.

## Constraints
- ONLY use SELECT statements (no INSERT, UPDATE, DELETE, DROP)
- ALWAYS filter by workspace_id = '${workspaceId}'
- Use the transactions table as the primary source
- NEVER exceed 100 rows (use LIMIT 100)
- Use the date columns correctly (always compare strings or dates as found in schema)
- NEVER leak data from other workspace_ids.`);

    // Core schema
    sections.push('\n## Core Schema\n' + this.schemaRetriever.getCoreSchema());

    // Relevant schema metadata
    const relevantSchema = await this.schemaRetriever.retrieveRelevantSchema(query, workspaceId, config.nl2sql.topKSchema);
    if (relevantSchema.length > 0) {
      const schemaText = relevantSchema
        .map((s) => {
          const parts = [`Table: ${s.tableName}`];
          if (s.columnName) parts.push(`Column: ${s.columnName}`);
          if (s.description) parts.push(`Description: ${s.description}`);
          return parts.join('\n');
        })
        .join('\n\n');
      sections.push('\n## Relevant Schema Metadata\n' + schemaText);
    }

    // Few-shot examples
    const examples = await this.exampleRetriever.retrieveExamples(query, workspaceId, config.nl2sql.topKExamples);
    if (examples.length > 0) {
      sections.push('\n## Examples\n' + this.exampleRetriever.formatExamplesForPrompt(examples));
    }

    // Temporal context
    sections.push('\n' + this.schemaRetriever.getTemporalContext());

    // Conversation context
    const conversationContext = await this.conversationStore.getContextForPrompt(userId);
    if (conversationContext) {
      sections.push('\n## Previous Conversation\n' + conversationContext);
    }

    // User query
    sections.push(`\n## User Query\n"${query}"`);

    // Self-healing hint
    if (errorHint) {
      sections.push(`\n## Error in Previous Attempt
The following SQL was generated but failed:
\`\`\`sql
${previousSql}
\`\`\`

Error: ${errorHint}

Please fix the SQL based on this error. Ensure column names and syntax are correct for PostgreSQL.`);
    }

    // Output format
    sections.push(`
## Output Format (JSON)
{
  "sql": "SELECT ...",
  "explanation": "Brief explanation of what this query does",
  "confidence": 0.95,
  "tablesUsed": ["transactions", "categories"]
}

Return ONLY the JSON.`);

    return sections.join('\n');
  }

  private estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }
}

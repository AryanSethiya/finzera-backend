/**
 * SQL Generator for NL2SQL
 *
 * Generates PostgreSQL from natural language (Ollama or Gemini).
 * Uses enriched entities for date/search grounding.
 */

import { StringOutputParser } from '@langchain/core/output_parsers';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ExampleRetriever } from './example-retriever.js';
import { SchemaRetriever } from './schema-retriever.js';
import { ConversationStore } from '../conversation/conversation-store.js';
import type { EnrichedQuery } from './query-enricher.js';
import { buildEnrichmentPromptSection, repairSqlDateRange } from './sql-enrichment.js';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';
import { LangChainTracer } from '@langchain/core/tracers/tracer_langchain';
import { SQLGenerationError } from './errors.js';
import { createChatModel } from './llm.js';

export interface SQLGenerationInput {
  query: string;
  workspaceId: string;
  userId: string;
  traceId: string;
  enriched?: EnrichedQuery;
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
  private llm: BaseChatModel;
  private exampleRetriever: ExampleRetriever;
  private schemaRetriever: SchemaRetriever;
  private conversationStore: ConversationStore;
  private tracer: LangChainTracer | null = null;

  constructor() {
    this.llm = createChatModel(0);
    this.exampleRetriever = new ExampleRetriever();
    this.schemaRetriever = new SchemaRetriever();
    this.conversationStore = new ConversationStore();

    if (config.langchain.apiKey && config.langchain.tracingV2) {
      this.tracer = new LangChainTracer({
        projectName: config.langchain.project,
      });
      logger.info({ project: config.langchain.project }, 'LangSmith tracer initialized for SQL generator');
    }
  }

  async generate(input: SQLGenerationInput): Promise<SQLGenerationOutput> {
    const { query, workspaceId, userId, traceId, enriched } = input;

    try {
      const prompt = await this.buildPrompt(
        query,
        workspaceId,
        userId,
        enriched,
        input.errorHint,
        input.previousSql
      );

      const chain = this.llm.pipe(new StringOutputParser());
      const invokeConfig = this.tracer ? { callbacks: [this.tracer] } : {};

      const startTime = Date.now();
      const response = await chain.invoke(prompt, invokeConfig);
      const latencyMs = Date.now() - startTime;

      const cleanJson = response.replace(/```json\n?|```/g, '').trim();
      // Tolerate prose around JSON from small local models
      const jsonMatch = cleanJson.match(/\{[\s\S]*\}/);
      const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleanJson) as LLMResponse;

      let sql = parsed.sql?.trim() ?? '';
      if (!sql) {
        throw new SQLGenerationError('Model returned empty SQL', { traceId, workspaceId });
      }

      // Force enricher date window when a relative phrase was resolved
      const start = enriched?.temporalResolution.startDate ?? enriched?.entities.dates?.startDate;
      const end = enriched?.temporalResolution.endDate ?? enriched?.entities.dates?.endDate;
      const hasRelativePhrase =
        enriched && Object.keys(enriched.temporalResolution.resolvedPhrases).length > 0;

      if (hasRelativePhrase && start && end) {
        const { sql: repaired, repaired: didRepair } = repairSqlDateRange(sql, start, end);
        if (didRepair) {
          logger.info({ traceId, start, end }, 'Repaired SQL date range from enricher');
          sql = repaired;
        }
      }

      if (this.tracer) {
        this.logToLangSmith(traceId, {
          query,
          sql,
          latencyMs,
          tokenCount: this.estimateTokens(prompt + response),
        });
      }

      return {
        sql,
        explanation: parsed.explanation || 'Generated SQL query',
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

  private async logToLangSmith(
    traceId: string,
    data: { query: string; sql: string; latencyMs: number; tokenCount: number }
  ): Promise<void> {
    logger.debug(
      { traceId, latencyMs: data.latencyMs, tokenCount: data.tokenCount },
      'SQL generation logged to LangSmith'
    );
  }

  private async buildPrompt(
    query: string,
    workspaceId: string,
    userId: string,
    enriched?: EnrichedQuery,
    errorHint?: string,
    previousSql?: string
  ): Promise<string> {
    const sections: string[] = [];

    sections.push(`You are an expert SQL generator for a financial analytics platform.
Convert the user's natural language query into a PostgreSQL query.

## Context Awareness (Multi-turn)
If the user's query is a follow-up (e.g., "What about this month?", "Show me more"), use the ## Previous Conversation history to understand the intent.
Always generate a standalone SQL query that includes all necessary filters from previous turns if they still apply.

## Constraints
- ONLY use SELECT statements (no INSERT, UPDATE, DELETE, DROP)
- ALWAYS filter by workspace_id = '${workspaceId}'
- Use the transactions table as the primary source (alias t when joining)
- NEVER exceed 100 rows (use LIMIT 100)
- Compare t.date using YYYY-MM-DD literals only (e.g. '2026-12-01'), never full ISO timestamps
- For "spend" / "spent" queries use t.type = 'expense' and SUM(t.amount::numeric)
- Use COALESCE(SUM(...), 0) when returning a total
- NEVER leak data from other workspace_ids
- When the user mentions a product/merchant/food item (tea, chai, coffee, etc.), search with OR across:
  t.merchant ILIKE '%term%', t.description ILIKE '%term%', t.notes ILIKE '%term%', AND c.name ILIKE '%term%'
  (LEFT JOIN categories c ON t.category_id = c.id)`);

    sections.push('\n## Core Schema\n' + this.schemaRetriever.getCoreSchema());

    const relevantSchema = await this.schemaRetriever.retrieveRelevantSchema(
      query,
      workspaceId,
      config.nl2sql.topKSchema
    );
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

    const examples = await this.exampleRetriever.retrieveExamples(
      query,
      workspaceId,
      config.nl2sql.topKExamples
    );
    if (examples.length > 0) {
      sections.push('\n## Examples\n' + this.exampleRetriever.formatExamplesForPrompt(examples));
    }

    sections.push('\n' + this.schemaRetriever.getTemporalContext());

    if (enriched) {
      const enrichmentSection = buildEnrichmentPromptSection(enriched);
      if (enrichmentSection) {
        sections.push('\n' + enrichmentSection);
      }
    }

    const conversationContext = await this.conversationStore.getContextForPrompt(userId);
    if (conversationContext) {
      sections.push('\n## Previous Conversation\n' + conversationContext);
    }

    sections.push(`\n## User Query\n"${query}"`);

    if (errorHint) {
      sections.push(`\n## Error in Previous Attempt
The following SQL was generated but failed:
\`\`\`sql
${previousSql}
\`\`\`

Error: ${errorHint}

Please fix the SQL based on this error. Ensure column names and syntax are correct for PostgreSQL.`);
    }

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

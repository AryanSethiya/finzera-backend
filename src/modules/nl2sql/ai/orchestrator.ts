/**
 * Orchestrator Agent for NL2SQL
 *
 * Main entry point that coordinates:
 * - Cache checking (exact + semantic)
 * - Intent classification
 * - SQL generation with retries
 * - Fallback to rule-based parser
 * - Event streaming
 */

import { NL2SQLService } from '../nl2sql.service.js';
import { ExactCache } from '../cache/exact-cache.js';
import { SemanticCache } from '../cache/semantic-cache.js';
import { ConversationStore } from '../conversation/conversation-store.js';
import { IntentClassifier, Intent } from './intent-classifier.js';
import { QueryEnricher } from './query-enricher.js';
import { SQLGenerator } from './sql-generator.js';
import { SQLValidator } from './sql-validator.js';
import { SQLExecutor } from './sql-executor.js';
import { AnalystAgent, type AnalystInsight } from './analyst-agent.js';
import { ProactiveAgent } from './proactive-agent.js';
import { TemplatePipeline } from './templates/template-pipeline.js';
import { NL2SQLEventPublisher } from '../../../queues/nl2sql-publisher.js';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';
import { NL2SQLError } from './errors.js';
import { NL2SQLResponse } from '../nl2sql.types.js';

export interface OrchestratorInput {
  query: string;
  workspaceId: string;
  userId: string;
}

export interface OrchestratorResult extends NL2SQLResponse {
  cacheHit: boolean;
  cacheType?: 'exact' | 'semantic';
  latencyMs: number;
  fallbackUsed?: boolean;
  /** Which path produced the answer */
  path?: 'template' | 'freeform' | 'rule_based';
  attemptCount: number;
  suggestions?: string[];
  tokenCount?: number;
  metadata?: {
    insight?: string;
    recommendation?: string;
    visualization?: Record<string, unknown>;
  };
}

export class OrchestratorAgent {
  private exactCache: ExactCache;
  private semanticCache: SemanticCache;
  private conversationStore: ConversationStore;
  private intentClassifier: IntentClassifier;
  private queryEnricher: QueryEnricher;
  private sqlGenerator: SQLGenerator;
  private sqlValidator: SQLValidator;
  private sqlExecutor: SQLExecutor;
  private analystAgent: AnalystAgent;
  private proactiveAgent: ProactiveAgent;
  private eventPublisher: NL2SQLEventPublisher;
  private templatePipeline: TemplatePipeline | null;

  private readonly maxRetries = config.nl2sql.maxRetries;
  private readonly baseRetryDelay = 500; // ms

  constructor() {
    this.exactCache = new ExactCache();
    this.semanticCache = new SemanticCache();
    this.conversationStore = new ConversationStore();
    this.intentClassifier = new IntentClassifier();
    this.queryEnricher = new QueryEnricher();
    this.sqlGenerator = new SQLGenerator();
    this.sqlValidator = new SQLValidator();
    this.sqlExecutor = new SQLExecutor();
    this.analystAgent = new AnalystAgent();
    this.proactiveAgent = new ProactiveAgent();
    this.eventPublisher = new NL2SQLEventPublisher();
    this.templatePipeline =
      config.nl2sql.templatesEnabled && config.llm.provider === 'ollama' ? new TemplatePipeline() : null;
  }

  /**
   * Execute the full NL2SQL pipeline
   */
  async execute(input: OrchestratorInput): Promise<OrchestratorResult> {
    const { query, workspaceId, userId } = input;
    const traceId = crypto.randomUUID();
    const startTime = Date.now();

    try {
      // Log query received
      await this.eventPublisher.logQueryReceived(workspaceId, userId, query, traceId);

      // STEP 1: Check caches
      const cacheResult = await this.checkCaches(query, workspaceId);
      if (cacheResult) {
        const latencyMs = Date.now() - startTime;
        await this.eventPublisher.logCacheHit(workspaceId, userId, query, traceId, latencyMs, cacheResult.type);

        // Save to conversation history
        await this.conversationStore.addToHistory(userId, {
          timestamp: new Date().toISOString(),
          userQuery: query,
          aiResponse: { sql: cacheResult.result.sql, explanation: cacheResult.result.explanation },
          executionResult: { success: true, rowCount: cacheResult.result.data?.length ?? 0 },
        });

        return {
          ...cacheResult.result,
          cacheHit: true,
          cacheType: cacheResult.type,
          latencyMs,
          attemptCount: 0,
        };
      }

      // Log cache miss
      await this.eventPublisher.logCacheMiss(workspaceId, userId, query, traceId);

       // STEP 2: Classify intent
      const classification = await this.intentClassifier.classify(query, workspaceId);
      logger.debug({ traceId, intent: classification.intent, confidence: classification.confidence }, 'Intent classified');

      // Handle Security Violations (The Guardian)
      if (classification.intent === Intent.SECURITY_VIOLATION) {
        return {
          sql: '',
          explanation: classification.suggestedResponse || "Access denied for security reasons.",
          data: [],
          cacheHit: false,
          latencyMs: Date.now() - startTime,
          attemptCount: 0,
        };
      }

      // Handle chat/greetings
      if (classification.intent === Intent.CHAT) {
        const chatResponse = this.handleChatIntent(query, userId);
        return {
          ...chatResponse,
          latencyMs: Date.now() - startTime,
        };
      }

      if (classification.intent === Intent.UNSUPPORTED) {
        throw new Error('Query intent could not be determined. Please rephrase your question.');
      }

      // STEP 2b: Template path (intent + JSON slots -> parameterized SQL).
      // Falls through to free-form SQL generation when it is not confident.
      const templateResult = await this.tryTemplatePath(query, workspaceId, userId, traceId, startTime);
      if (templateResult) {
        return templateResult;
      }

      // STEP 3: Enrich query (extract entities, resolve dates)
      const enrichedQuery = await this.queryEnricher.enrich(query, workspaceId);
      logger.debug({ traceId, entities: enrichedQuery.entities }, 'Query enriched');

      // STEP 4: Generate SQL with retries (Self-healing loop)
      let lastError: Error | null = null;
      let attemptCount = 0;
      let lastGeneratedSql: string | undefined;

      for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
        attemptCount = attempt;

        try {
          const sqlResult = await this.sqlGenerator.generate({
            query,
            workspaceId,
            userId,
            traceId,
            enriched: enrichedQuery,
            errorHint: lastError?.message,
            previousSql: lastGeneratedSql
          });

          lastGeneratedSql = sqlResult.sql;

          // STEP 5: Validate SQL
          const validation = await this.sqlValidator.validate(sqlResult.sql, workspaceId);
          if (!validation.isValid) {
            throw new Error(validation.error || 'SQL validation failed');
          }

          logger.debug({ traceId, validatedSql: validation.validatedSql.substring(0, 100) }, 'SQL validated');

          // STEP 6: Execute SQL
          const execution = await this.sqlExecutor.execute(validation.validatedSql, workspaceId);
          
          if (!execution.success) {
            throw new Error(execution.error || 'SQL execution failed');
          }

          // STEP 7: Analyst insights (optional — off by default for local/soft-launch speed)
          let insight: AnalystInsight = {
            answer: sqlResult.explanation || `Found ${execution.rowCount} result(s).`,
          };

          if (config.nl2sql.enableAnalyst) {
            insight = await this.analystAgent.generateInsight(
              query,
              execution.data,
              validation.validatedSql,
              workspaceId
            );
          }

          // STEP 8: Proactive suggestions (optional)
          let suggestions: string[] = [];
          if (config.nl2sql.enableSuggestions) {
            const historyContext = await this.conversationStore.getContextForPrompt(userId, 2);
            suggestions = await this.proactiveAgent.generateSuggestions(
              query,
              insight.answer,
              historyContext
            );
          }

          const result: OrchestratorResult = {
            sql: validation.validatedSql,
            explanation: insight.answer,
            data: execution.data,
            cacheHit: false,
            latencyMs: Date.now() - startTime,
            tokenCount: sqlResult.tokenCount,
            attemptCount,
            path: 'freeform',
            suggestions,
            metadata: {
              insight: insight.insight,
              recommendation: insight.recommendation,
              visualization: insight.visualization
            }
          };

          // Cache the result
          await this.cacheResult(query, workspaceId, result);

          // Save to conversation history
          await this.conversationStore.addToHistory(userId, {
            timestamp: new Date().toISOString(),
            userQuery: query,
            aiResponse: { sql: result.sql, explanation: result.explanation },
            executionResult: { success: true, rowCount: execution.rowCount },
          });

          // Log success
          await this.eventPublisher.logSQLExecuted(
            workspaceId,
            userId,
            result.sql,
            traceId,
            result.latencyMs,
            execution.rowCount
          );

          return result;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          logger.warn({ traceId, attempt, error: lastError.message }, 'SQL generation attempt failed');

          // Log error
          await this.eventPublisher.logError(workspaceId, userId, query, lastError, traceId, attempt);

          if (attempt < this.maxRetries) {
            // Exponential backoff
            const delay = this.baseRetryDelay * Math.pow(2, attempt - 1);
            logger.debug({ traceId, delay, attempt }, 'Retrying with exponential backoff');
            await new Promise((resolve) => setTimeout(resolve, delay));
          }
        }
      }

      // STEP 4: All retries failed - use fallback
      await this.eventPublisher.logFallbackTriggered(
        workspaceId,
        userId,
        query,
        traceId,
        lastError?.message
      );

      const fallbackResult = await this.useRuleBasedFallback(query, workspaceId, userId);
      if (fallbackResult) {
        return {
          ...fallbackResult,
          cacheHit: false,
          fallbackUsed: true,
          latencyMs: Date.now() - startTime,
          attemptCount,
        };
      }

      // STEP 5: All fallbacks failed
      throw new NL2SQLError(500, 'PIPELINE_FAILED', `NL2SQL pipeline failed after ${this.maxRetries} attempts: ${lastError?.message}`);
    } catch (error) {
      const finalError = error instanceof Error ? error : new Error(String(error));
      
      // Save error to conversation history
      await this.conversationStore.addToHistory(userId, {
        timestamp: new Date().toISOString(),
        userQuery: query,
        aiResponse: { error: finalError.message },
      });

      logger.error({ traceId, workspaceId, userId, error: finalError }, 'NL2SQL orchestration failed');
      throw finalError;
    }
  }

  /**
   * Run the template path. Returns null to fall back to free-form SQL.
   */
  private async tryTemplatePath(
    query: string,
    workspaceId: string,
    userId: string,
    traceId: string,
    startTime: number
  ): Promise<OrchestratorResult | null> {
    if (!this.templatePipeline) return null;

    let outcome;
    try {
      outcome = await this.templatePipeline.run(query, workspaceId);
    } catch (error) {
      logger.warn({ traceId, error }, 'Template path threw, falling back to free-form SQL');
      return null;
    }

    if (outcome.status !== 'ok') {
      logger.debug({ traceId, reason: outcome.reason }, 'Template path fell back to free-form SQL');
      return null;
    }

    const result: OrchestratorResult = {
      sql: outcome.sql,
      explanation: outcome.explanation,
      data: outcome.data,
      cacheHit: false,
      latencyMs: Date.now() - startTime,
      attemptCount: outcome.attempts,
      path: 'template',
      suggestions: [],
    };

    await this.cacheResult(query, workspaceId, result);
    await this.conversationStore.addToHistory(userId, {
      timestamp: new Date().toISOString(),
      userQuery: query,
      aiResponse: { sql: result.sql, explanation: result.explanation },
      executionResult: { success: true, rowCount: outcome.data.length },
    });
    await this.eventPublisher.logSQLExecuted(
      workspaceId,
      userId,
      result.sql,
      traceId,
      result.latencyMs,
      outcome.data.length
    );

    logger.info({ traceId, intent: outcome.slots.intent, latencyMs: result.latencyMs }, 'Answered via template path');
    return result;
  }

  /**
   * Check both exact and semantic caches
   */
  private async checkCaches(
    query: string,
    workspaceId: string
  ): Promise<{ type: 'exact' | 'semantic'; result: NL2SQLResponse } | null> {
    // Check exact cache first (faster)
    const exactResult = await this.exactCache.get(workspaceId, query);
    if (exactResult) {
      return { type: 'exact', result: exactResult };
    }

    // Check semantic cache
    const semanticResult = await this.semanticCache.get(workspaceId, query);
    if (semanticResult) {
      return { type: 'semantic', result: semanticResult };
    }

    return null;
  }

  /**
   * Cache the result for future queries
   */
  private async cacheResult(
    query: string,
    workspaceId: string,
    result: OrchestratorResult
  ): Promise<void> {
    await this.exactCache.set(workspaceId, query, result);
    await this.semanticCache.set(workspaceId, query, result);
  }

  /**
   * Handle chat/greeting intents
   */
  private handleChatIntent(query: string, _userId: string): OrchestratorResult {
    const responses: Record<string, string> = {
      greeting: "Hello! I'm your financial analytics assistant. Ask me about your spending, transactions, or account balances!",
      thanks: "You're welcome! Feel free to ask if you have more questions about your finances.",
    };

    const lowerQuery = query.toLowerCase();
    let response = responses.greeting;

    if (lowerQuery.includes('thank')) {
      response = responses.thanks;
    }

    return {
      sql: '',
      explanation: response,
      data: [],
      cacheHit: false,
      latencyMs: 0,
      attemptCount: 0,
    };
  }

  /**
   * Fallback to rule-based NL2SQL parser
   */
  private async useRuleBasedFallback(
    query: string,
    workspaceId: string,
    userId: string
  ): Promise<OrchestratorResult | null> {
    try {
      logger.info({ workspaceId, query }, 'Using rule-based fallback');

      const service = new NL2SQLService(workspaceId);
      const response = await service.executeQuery(query);

      const result: OrchestratorResult = {
        sql: response.sql,
        explanation: response.explanation + ' (Rule-based fallback)',
        data: response.data,
        cacheHit: false,
        latencyMs: 0,
        attemptCount: this.maxRetries,
        fallbackUsed: true,
        path: 'rule_based',
      };

      // Cache the fallback result
      await this.cacheResult(query, workspaceId, result);

      // Save to conversation history
      await this.conversationStore.addToHistory(userId, {
        timestamp: new Date().toISOString(),
        userQuery: query,
        aiResponse: { sql: result.sql, explanation: result.explanation },
        executionResult: { success: true, rowCount: result.data?.length ?? 0 },
      });

      return result;
    } catch (error) {
      logger.error({ workspaceId, query, error }, 'Rule-based fallback failed');
      return null;
    }
  }
}

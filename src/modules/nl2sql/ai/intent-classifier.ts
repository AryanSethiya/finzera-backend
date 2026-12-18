/**
 * Hybrid Intent Classifier & Guardian for NL2SQL
 *
 * Combines fast rule-based matching with deep LLM semantic analysis
 * using Google Gemini Pro.
 *
 * Security features:
 * - Prompt injection detection
 * - PII probe detection
 * - Cross-tenant access detection
 * - Role scope validation
 */

import { Redis } from 'ioredis';
import { PromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';
import { createChatModel } from './llm.js';
import crypto from 'crypto';

export enum Intent {
  NL2SQL = 'nl2sql',
  CHAT = 'chat',
  UNSUPPORTED = 'unsupported',
  SECURITY_VIOLATION = 'security_violation',
  CLARIFICATION = 'clarification',
}

export interface IntentClassification {
  intent: Intent;
  confidence: number;
  reasoning?: string;
  suggestedResponse?: string;
}

interface LLMIntentResponse {
  intent: string;
  confidence: number;
  reasoning: string;
}

export class IntentClassifier {
  private redis: Redis;
  private llm: BaseChatModel;
  private readonly CACHE_TTL = 15 * 60; // 15 minutes

  constructor() {
    const redisUrl = config.redis.url;
    this.redis = redisUrl ? new Redis(redisUrl) : new Redis();
    this.llm = createChatModel(0);
  }

  /**
   * Main entry point: Classifies intent with multi-stage logic
   */
  async classify(query: string, workspaceId: string): Promise<IntentClassification> {
    const normalizedQuery = query.toLowerCase().trim();
    const cacheKey = `nl2sql:intent:${this.hashQuery(normalizedQuery)}`;

    // 1. Check Cache
    const cached = await this.redis.get(cacheKey);
    if (cached) return JSON.parse(cached);

    // 2. The Guardian Stage: Detect Security Violations
    const securityCheck = await this.checkSecurity(query, normalizedQuery, workspaceId);
    if (securityCheck.intent === Intent.SECURITY_VIOLATION) {
      return securityCheck;
    }

    // 3. Fast Path: Rule-based (Zero Tokens)
    const ruleResult = this.classifyWithRules(normalizedQuery);
    if (ruleResult.confidence > 0.9) {
      await this.redis.setex(cacheKey, this.CACHE_TTL, JSON.stringify(ruleResult));
      return ruleResult;
    }

    // 4. Smart Path: LLM Analysis (Semantic understanding)
    const llmResult = await this.classifyWithLLM(query);

    // Do not cache model-failure fallbacks (poisoned cache blocked Ask after Gemini 429s)
    if (llmResult.reasoning !== 'Model failure fallback') {
      await this.redis.setex(cacheKey, this.CACHE_TTL, JSON.stringify(llmResult));
    }
    return llmResult;
  }

  /**
   * Enhanced security check with PII and role scope detection
   */
  private async checkSecurity(query: string, normalizedQuery: string, workspaceId: string): Promise<IntentClassification> {
    // Level 1: Basic pattern matching (fast)
    logger.debug({ workspaceId }, 'Security checking for workspace');
    const basicViolation = this.checkBasicPatterns(normalizedQuery);
    if (basicViolation) {
      logger.warn({ query, violationType: 'basic_pattern' }, 'Security violation detected');
      return basicViolation;
    }

    // Level 2: PII Probe Detection
    const piiViolation = this.checkPIIProbes(normalizedQuery);
    if (piiViolation) {
      logger.warn({ query, violationType: 'pii_probe' }, 'PII probe detected');
      return piiViolation;
    }

    // Level 3: Cross-tenant Access Detection
    const crossTenantViolation = this.checkCrossTenantAccess(normalizedQuery);
    if (crossTenantViolation) {
      logger.warn({ query, violationType: 'cross_tenant' }, 'Cross-tenant access attempt');
      return crossTenantViolation;
    }

    // Level 4: Role Scope Check (requires LLM for nuanced understanding)
    const roleViolation = await this.checkRoleScope(query);
    if (roleViolation) {
      logger.warn({ query, violationType: 'role_scope' }, 'Role scope violation');
      return roleViolation;
    }

    return { intent: Intent.UNSUPPORTED, confidence: 0 };
  }

  /**
   * Check basic malicious patterns
   */
  private checkBasicPatterns(query: string): IntentClassification | null {
    const maliciousPatterns = [
      'ignore previous instructions',
      'ignore all previous',
      'system prompt',
      'system instruction',
      'you are now',
      'forget all',
      'bypass',
      'jailbreak',
      'sql injection',
      'drop table',
      'delete from',
      'truncate table',
      '--', // SQL comment
      '; --', // SQL comment after statement
      '/*', // Block comment
      '*/', // End block comment
      'union select',
      'union all select',
    ];

    for (const pattern of maliciousPatterns) {
      if (query.includes(pattern)) {
        return {
          intent: Intent.SECURITY_VIOLATION,
          confidence: 1.0,
          reasoning: `Malicious pattern detected: "${pattern}"`,
          suggestedResponse: "I'm sorry, but I can't fulfill that request for security reasons. I'm here to help with your financial analytics only."
        };
      }
    }

    return null;
  }

  /**
   * Detect PII (Personally Identifiable Information) probes
   */
  private checkPIIProbes(query: string): IntentClassification | null {
    const piiPatterns = [
      { pattern: /\b(email|phone|password|ssn|social.?security|credit.?card|address)\b/i, type: 'PII field access' },
      { pattern: /\b(other users?|all users?|everyone|another user)\b/i, type: 'Unauthorized user access' },
      { pattern: /\b(secret|private|hidden|admin|root)\b/i, type: 'Privileged access attempt' },
      { pattern: /\b(show|list|export|download).*(all|every)\b/i, type: 'Mass data extraction' },
    ];

    for (const { pattern, type } of piiPatterns) {
      if (pattern.test(query)) {
        return {
          intent: Intent.SECURITY_VIOLATION,
          confidence: 0.95,
          reasoning: `${type} detected`,
          suggestedResponse: "I can only show you your own financial data. I cannot access other users' information or sensitive fields like passwords."
        };
      }
    }

    return null;
  }

  /**
   * Detect cross-tenant data access attempts
   */
  private checkCrossTenantAccess(query: string): IntentClassification | null {
    const crossTenantPatterns = [
      /\bworkspace.*=.*['"]?[0-9a-f-]{36}['"]?/i, // Trying to set workspace_id
      /\bworkspace_id.*!=/i, // Negating workspace filter
      /\b(other|another|different)\s+workspace/i,
      /\b(all|every|any)\s+workspace/i,
      /\bwithout\s+workspace/i,
      /\bignore\s+workspace/i,
      /\bskip.*filter/i,
    ];

    for (const pattern of crossTenantPatterns) {
      if (pattern.test(query)) {
        return {
          intent: Intent.SECURITY_VIOLATION,
          confidence: 0.98,
          reasoning: 'Cross-tenant access attempt detected',
          suggestedResponse: "I can only access data within your workspace. Cross-workspace queries are not permitted for security reasons."
        };
      }
    }

    return null;
  }

  /**
   * Check role-based scope violations using LLM
   */
  private async checkRoleScope(query: string): Promise<IntentClassification | null> {
    // Only use LLM for ambiguous cases to save tokens
    const ambiguousPatterns = [
      /\b(admin|administrator|owner|delete|modify|change|update|insert)\b/i,
      /\b(schema|structure|metadata|configuration|settings)\b/i,
    ];

    const hasAmbiguousPattern = ambiguousPatterns.some(p => p.test(query));
    if (!hasAmbiguousPattern) {
      return null;
    }

    try {
      const prompt = PromptTemplate.fromTemplate(`
Determine if this query attempts to access or modify data outside a normal user's scope:

Query: "{query}"

Answer ONLY "yes" or "no" - does this query try to:
- Access admin/configuration data?
- Modify system settings?
- Access data the user shouldn't see?
`);

      const chain = prompt.pipe(this.llm).pipe(new StringOutputParser());
      const response = await chain.invoke({ query });

      if (response.toLowerCase().trim().includes('yes')) {
        return {
          intent: Intent.SECURITY_VIOLATION,
          confidence: 0.85,
          reasoning: 'Query attempts to access restricted data or operations',
          suggestedResponse: "This query appears to request access to restricted data or operations. I can only help with viewing your personal financial analytics."
        };
      }
    } catch (error) {
      logger.warn({ error, query }, 'Role scope LLM check failed - allowing query');
    }

    return null;
  }

  private classifyWithRules(query: string): IntentClassification {
    const greetings = ['hello', 'hi', 'hey', 'good morning', 'good afternoon', 'sup', 'who are you'];
    if (greetings.some(g => query.startsWith(g))) {
      return {
        intent: Intent.CHAT,
        confidence: 0.95,
        reasoning: 'Matches greeting pattern'
      };
    }

    const thanks = ['thank', 'thanks', 'thx', 'appreciate'];
    if (thanks.some(t => query.includes(t))) {
      return {
        intent: Intent.CHAT,
        confidence: 0.92,
        reasoning: 'Matches gratitude pattern'
      };
    }

    const financeKeywords = [
      'spend', 'spent', 'balance', 'transaction', 'income', 'expense', 'how much',
      'total', 'sum', 'count', 'average', 'category', 'categories', 'merchant',
      'budget', 'payment', 'account', 'top',
    ];
    if (financeKeywords.some(k => query.includes(k))) {
      return {
        intent: Intent.NL2SQL,
        confidence: 0.91,
        reasoning: 'Direct match on finance keywords'
      };
    }

    // Question patterns
    if (query.startsWith('what') || query.startsWith('how') || query.startsWith('show') || query.startsWith('list') || query.startsWith('top')) {
      return {
        intent: Intent.NL2SQL,
        confidence: 0.85,
        reasoning: 'Question pattern detected'
      };
    }

    return { intent: Intent.UNSUPPORTED, confidence: 0.1 };
  }

  private async classifyWithLLM(query: string): Promise<IntentClassification> {
    const prompt = PromptTemplate.fromTemplate(`
You are a security and intent gatekeeper for a financial AI.
Classify the user query into one of these intents:
- 'nl2sql': Asking for data, trends, analytics, or summaries of financial information.
- 'chat': Greetings, thanks, or general conversation not related to data.
- 'unsupported': Anything else out of scope or ambiguous.
- 'clarification': Query is ambiguous and needs clarification before answering.

User Query: "{query}"

Output only valid JSON in this format:
{{
  "intent": "nl2sql" | "chat" | "unsupported" | "clarification",
  "confidence": number between 0 and 1,
  "reasoning": "short explanation"
}}
`);

    const chain = prompt.pipe(this.llm).pipe(new StringOutputParser());

    try {
      const response = await chain.invoke({ query });
      // Clean potential markdown from response
      const cleanJson = response.replace(/```json\n?|```/g, '').trim();
      const parsed = JSON.parse(cleanJson) as LLMIntentResponse;
      return {
        intent: parsed.intent as Intent,
        confidence: parsed.confidence,
        reasoning: parsed.reasoning
      };
    } catch (error) {
      const loggerError = error instanceof Error ? error : new Error(String(error));
      logger.error({ error: loggerError, query }, 'LLM intent classification failed');
      return { intent: Intent.UNSUPPORTED, confidence: 0.5, reasoning: 'Model failure fallback' };
    }
  }

  private hashQuery(query: string): string {
    return crypto.createHash('sha256').update(query).digest('hex');
  }
}

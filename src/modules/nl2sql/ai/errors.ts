
import { HttpError } from '../../../utils/http-error.js';

export class NL2SQLError extends HttpError {
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(status, code, message, details);
    this.name = 'NL2SQLError';
  }
}

export class SecurityViolationError extends NL2SQLError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(403, 'SECURITY_VIOLATION', message, details);
  }
}

export class ModelLatencyError extends NL2SQLError {
  constructor(message: string = 'AI is taking too long to respond. Please try again or simplify your query.', details?: Record<string, unknown>) {
    super(504, 'AI_GATEWAY_TIMEOUT', message, details);
  }
}

export class SchemaRetrievalError extends NL2SQLError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(500, 'SCHEMA_RETRIEVAL_FAILED', message, details);
  }
}

export class SQLGenerationError extends NL2SQLError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(500, 'SQL_GENERATION_FAILED', message, details);
  }
}

export class ContextOverflowError extends NL2SQLError {
  constructor(message: string = 'The conversation context is too large. Truncating history.', details?: Record<string, unknown>) {
    super(400, 'CONTEXT_OVERFLOW', message, details);
  }
}

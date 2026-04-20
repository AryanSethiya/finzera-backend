import { Request, Response, NextFunction } from 'express';
import { logger } from '../../utils/logger.js';
import { HttpError } from '../../utils/http-error.js';
import { ZodError } from 'zod';

export interface ErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response<ErrorResponse>,
  _next: NextFunction
): void {
  // Log the error
  logger.error({
    err,
    name: err.name,
    stack: err.stack,
  }, 'Unhandled error');

  // Handle known HTTP errors
  if (err instanceof HttpError) {
    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
    });
    return;
  }

  // Handle Zod validation errors
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: err.errors.reduce(
          (acc, e) => ({ ...acc, [e.path.join('.')]: e.message }),
          {}
        ),
      },
    });
    return;
  }

  // Handle unknown errors - don't leak details
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    },
  });
}

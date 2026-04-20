export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

// Factory methods for common HTTP errors
export const errors = {
  badRequest: (message = 'Bad request', code = 'BAD_REQUEST'): HttpError =>
    new HttpError(400, code, message),

  unauthorized: (message = 'Unauthorized', code = 'UNAUTHORIZED'): HttpError =>
    new HttpError(401, code, message),

  forbidden: (message = 'Forbidden', code = 'FORBIDDEN'): HttpError =>
    new HttpError(403, code, message),

  notFound: (message = 'Not found', code = 'NOT_FOUND'): HttpError =>
    new HttpError(404, code, message),

  conflict: (message = 'Conflict', code = 'CONFLICT'): HttpError =>
    new HttpError(409, code, message),

  tooManyRequests: (message = 'Too many requests', code = 'RATE_LIMIT_EXCEEDED'): HttpError =>
    new HttpError(429, code, message),

  internal: (message = 'Internal server error', code = 'INTERNAL_ERROR'): HttpError =>
    new HttpError(500, code, message),

  notImplemented: (message = 'Not implemented', code = 'NOT_IMPLEMENTED'): HttpError =>
    new HttpError(501, code, message),

  unavailable: (message = 'Service unavailable', code = 'SERVICE_UNAVAILABLE'): HttpError =>
    new HttpError(503, code, message),
};

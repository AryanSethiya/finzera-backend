import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';

/**
 * Middleware to add a unique Request ID to every request.
 * Useful for distributed tracing and log correlation.
 */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  // Check if request ID already exists in headers (from proxy/load balancer)
  const requestId = (req.headers['x-request-id'] as string) || uuidv4();

  // Attach to request object for use in controllers/services
  req.id = requestId;

  // Add to response headers so client can report it in case of errors
  res.setHeader('X-Request-ID', requestId);

  next();
}

// Extend Express Request type to include id
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      id: string;
    }
  }
}

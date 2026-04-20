import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../../config/index.js';
import { errors } from '../../utils/http-error.js';

export interface JwtPayload {
  userId: string;
  email: string;
  workspaceId?: string;
}

export interface AuthRequest extends Request {
  user?: JwtPayload;
}

export async function authMiddleware(
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw errors.unauthorized('Missing or invalid authorization header');
    }

    const token = authHeader.substring(7);

    const payload = jwt.verify(token, config.jwt.secret) as JwtPayload;

    req.user = payload;

    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      next(errors.unauthorized('Invalid token'));
    } else if (error instanceof jwt.TokenExpiredError) {
      next(errors.unauthorized('Token expired'));
    } else {
      next(error);
    }
  }
}

import { Router } from 'express';
import * as authController from './auth.controller.js';
import { authMiddleware } from '../../core/middleware/auth.js';
import { authLimiter } from '../../core/middleware/rate-limiter.js';

const router = Router();

// Public routes (rate limited)
router.post('/register', authLimiter, authController.register);
router.post('/login', authLimiter, authController.login);
router.post('/refresh', authLimiter, authController.refreshToken);
router.post('/forgot', authLimiter, authController.forgotPassword);
router.post('/reset', authLimiter, authController.resetPassword);
router.post('/verify-email', authLimiter, authController.verifyEmail);

// Protected routes
router.get('/me', authMiddleware, authController.getCurrentUser);
router.post('/logout', authMiddleware, authController.logout);
router.post('/resend-verification', authMiddleware, authLimiter, authController.resendVerification);

export { router as authRoutes };

import { Response } from 'express';
import { AuthService } from './auth.service.js';
import { AuthRequest } from '../../core/middleware/auth.js';
import { registerSchema, loginSchema, refreshTokenSchema, forgotPasswordSchema, resetPasswordSchema, verifyEmailSchema } from './auth.schema.js';
import { asyncHandler } from '../../utils/async-handler.js';

const authService = new AuthService();

export const register = asyncHandler(async (req: AuthRequest, res: Response) => {
  const input = registerSchema.parse(req.body);
  const result = await authService.register(input);
  res.status(201).json(result);
});

export const verifyEmail = asyncHandler(async (req: AuthRequest, res: Response) => {
  const input = verifyEmailSchema.parse(req.body);
  await authService.verifyEmail(input.token);
  res.status(200).json({ message: 'Email verified successfully' });
});

export const resendVerification = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }
  await authService.resendVerification(req.user.userId);
  res.status(200).json({ message: 'If your email is unverified, a new link has been sent' });
});

export const login = asyncHandler(async (req: AuthRequest, res: Response) => {
  const input = loginSchema.parse(req.body);
  const result = await authService.login(input);
  res.status(200).json(result);
});

export const refreshToken = asyncHandler(async (req: AuthRequest, res: Response) => {
  const input = refreshTokenSchema.parse(req.body);
  const tokens = await authService.refreshToken(input.refreshToken);
  res.status(200).json(tokens);
});

export const logout = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }
  await authService.logout(req.user.userId);
  res.status(200).json({ message: 'Logged out successfully' });
});

export const forgotPassword = asyncHandler(async (req: AuthRequest, res: Response) => {
  const input = forgotPasswordSchema.parse(req.body);
  await authService.forgotPassword(input.email);
  // Always return success to prevent email enumeration
  res.status(200).json({ message: 'If the email exists, a reset link has been sent' });
});

export const resetPassword = asyncHandler(async (req: AuthRequest, res: Response) => {
  const input = resetPasswordSchema.parse(req.body);
  await authService.resetPassword(input.token, input.password);
  res.status(200).json({ message: 'Password reset successfully' });
});

export const getCurrentUser = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }
  const user = await authService.getCurrentUser(req.user.userId);
  res.status(200).json({
    user,
    tokenPayload: req.user
  });
});

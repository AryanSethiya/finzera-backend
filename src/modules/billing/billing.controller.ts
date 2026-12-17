import { Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../../core/middleware/auth.js';
import { asyncHandler } from '../../utils/async-handler.js';
import { billingService } from './billing.service.js';

const checkoutSchema = z.object({
  workspaceId: z.string().uuid(),
});

const manualPlanSchema = z.object({
  workspaceId: z.string().uuid(),
  plan: z.enum(['free', 'pro', 'enterprise']),
});

export const getPlan = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }
  const workspaceId = (req.query.workspaceId as string) || req.user.workspaceId;
  const status = await billingService.getPlanStatus(workspaceId, req.user.userId);
  res.status(200).json(status);
});

export const createCheckout = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }
  const input = checkoutSchema.parse(req.body);
  const result = await billingService.createCheckoutSession(
    input.workspaceId,
    req.user.userId,
    req.user.email
  );
  res.status(200).json(result);
});

export const setPlanManual = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }
  const input = manualPlanSchema.parse(req.body);
  await billingService.setPlanManual(input.workspaceId, req.user.userId, input.plan);
  res.status(200).json({ message: `Plan set to ${input.plan}` });
});

export const stripeWebhook = asyncHandler(async (req: AuthRequest, res: Response) => {
  const signature = req.headers['stripe-signature'];
  if (!signature || typeof signature !== 'string') {
    res.status(400).json({ error: { code: 'MISSING_SIGNATURE', message: 'Missing Stripe-Signature' } });
    return;
  }
  const rawBody = req.body as Buffer;
  await billingService.handleWebhook(rawBody, signature);
  res.status(200).json({ received: true });
});

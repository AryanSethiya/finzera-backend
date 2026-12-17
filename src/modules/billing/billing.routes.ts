import { Router } from 'express';
import { authMiddleware } from '../../core/middleware/auth.js';
import * as controller from './billing.controller.js';

export const billingRoutes = Router();

billingRoutes.get('/plan', authMiddleware, controller.getPlan);
billingRoutes.post('/checkout', authMiddleware, controller.createCheckout);
billingRoutes.post('/plan/manual', authMiddleware, controller.setPlanManual);

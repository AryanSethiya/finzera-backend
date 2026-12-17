import Stripe from 'stripe';
import { eq } from 'drizzle-orm';
import { config } from '@config/index.js';
import { db } from '@db/connection.js';
import { workspaces } from '@db/schema/core.js';
import { errors } from '@utils/http-error.js';
import { logger } from '@utils/logger.js';
import { getWorkspacePlan, PLAN_LIMITS } from './plan-quotas.js';
import { WorkspaceRepository } from '../workspace/workspace.repository.js';

export class BillingService {
  private stripe: Stripe | null = null;
  private workspaceRepo = new WorkspaceRepository(db);

  private getStripe(): Stripe {
    if (!config.billing.stripeSecretKey) {
      throw errors.unavailable('Stripe is not configured', 'STRIPE_NOT_CONFIGURED');
    }
    if (!this.stripe) {
      this.stripe = new Stripe(config.billing.stripeSecretKey);
    }
    return this.stripe;
  }

  async getPlanStatus(workspaceId: string, userId: string): Promise<{
    plan: string;
    limits: (typeof PLAN_LIMITS)[keyof typeof PLAN_LIMITS];
  }> {
    const member = await this.workspaceRepo.findMember(workspaceId, userId);
    if (!member) {
      throw errors.forbidden('Not a workspace member', 'NOT_WORKSPACE_MEMBER');
    }
    const plan = await getWorkspacePlan(workspaceId);
    return { plan, limits: PLAN_LIMITS[plan] };
  }

  async createCheckoutSession(workspaceId: string, userId: string, email: string): Promise<{ url: string }> {
    const member = await this.workspaceRepo.findMember(workspaceId, userId);
    if (!member || (member.role !== 'owner' && member.role !== 'admin')) {
      throw errors.forbidden('Only owners/admins can upgrade', 'INSUFFICIENT_PERMISSIONS');
    }
    if (!config.billing.stripePricePro) {
      throw errors.unavailable('Stripe price is not configured', 'STRIPE_PRICE_MISSING');
    }

    const stripe = this.getStripe();
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer_email: email,
      line_items: [{ price: config.billing.stripePricePro, quantity: 1 }],
      success_url: config.billing.successUrl,
      cancel_url: config.billing.cancelUrl,
      metadata: { workspaceId, userId },
    });

    if (!session.url) {
      throw errors.internal('Stripe did not return a checkout URL');
    }

    return { url: session.url };
  }

  async handleWebhook(rawBody: Buffer, signature: string): Promise<void> {
    if (!config.billing.stripeWebhookSecret) {
      throw errors.unavailable('Stripe webhook secret is not configured', 'STRIPE_WEBHOOK_MISSING');
    }

    const stripe = this.getStripe();
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(
        rawBody,
        signature,
        config.billing.stripeWebhookSecret
      );
    } catch (err) {
      logger.warn({ err }, 'Invalid Stripe webhook signature');
      throw errors.unauthorized('Invalid Stripe signature', 'INVALID_STRIPE_SIGNATURE');
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      const workspaceId = session.metadata?.workspaceId;
      if (workspaceId) {
        await db
          .update(workspaces)
          .set({ plan: 'pro', updatedAt: new Date() })
          .where(eq(workspaces.id, workspaceId));
        logger.info({ workspaceId }, 'Workspace upgraded to pro via Stripe');
      }
    }
  }

  /** Dev/soft-launch helper when Stripe keys are absent */
  async setPlanManual(workspaceId: string, userId: string, plan: 'free' | 'pro' | 'enterprise'): Promise<void> {
    const member = await this.workspaceRepo.findMember(workspaceId, userId);
    if (!member || member.role !== 'owner') {
      throw errors.forbidden('Only owners can change plan manually', 'INSUFFICIENT_PERMISSIONS');
    }
    if (config.app.nodeEnv === 'production' && config.billing.stripeSecretKey) {
      throw errors.forbidden('Manual plan changes disabled when Stripe is configured', 'MANUAL_PLAN_DISABLED');
    }
    await db
      .update(workspaces)
      .set({ plan, updatedAt: new Date() })
      .where(eq(workspaces.id, workspaceId));
  }
}

export const billingService = new BillingService();

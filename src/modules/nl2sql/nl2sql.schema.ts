import { z } from 'zod';

export const nl2sqlRequestSchema = z.object({
  query: z
    .string()
    .min(1, 'Query cannot be empty')
    .max(500, 'Query too long'),
});

export type NL2SQLRequestInput = z.infer<typeof nl2sqlRequestSchema>;

export const nl2sqlFeedbackSchema = z.object({
  traceId: z.string().uuid('Invalid trace ID format'),
  helpful: z.boolean(),
  correction: z.string().optional(),
  feedbackType: z.enum(['thumbs_up', 'thumbs_down', 'correction']).optional(),
});

export type NL2SQLFeedbackInput = z.infer<typeof nl2sqlFeedbackSchema>;

export const nl2sqlHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type NL2SQLHistoryQuery = z.infer<typeof nl2sqlHistoryQuerySchema>;

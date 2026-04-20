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

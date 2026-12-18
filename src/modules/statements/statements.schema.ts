import { z } from 'zod';

/** Fields sent next to the file in the multipart upload (all strings on the wire). */
export const uploadStatementSchema = z.object({
  password: z.string().max(128).optional(),
  accountId: z.string().uuid('Invalid account ID').optional().or(z.literal('').transform(() => undefined)),
  currency: z.string().regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter code').transform((s) => s.toUpperCase()).optional(),
  threshold: z.coerce.number().min(0.5).max(1).optional(),
  dateOrder: z.enum(['dmy', 'mdy']).optional(),
});

export const commitStatementSchema = z.object({
  accountId: z.string().uuid('Invalid account ID').nullable().optional(),
  rows: z
    .array(
      z.object({
        id: z.string().uuid(),
        include: z.boolean().optional(),
        categoryId: z.string().uuid().nullable().optional(),
        type: z.enum(['income', 'expense']).optional(),
        description: z.string().min(1).max(500).optional(),
      })
    )
    .max(5000)
    .default([]),
});

export type UploadStatementInput = z.infer<typeof uploadStatementSchema>;
export type CommitStatementInput = z.infer<typeof commitStatementSchema>;

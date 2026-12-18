import type { NextFunction, Response } from 'express';
import multer from 'multer';
import type { AuthRequest } from '../../core/middleware/auth.js';
import { asyncHandler } from '../../utils/async-handler.js';
import { HttpError, errors } from '../../utils/http-error.js';
import { config } from '../../config/index.js';
import { NL2SQLCacheManager } from '../nl2sql/cache/cache-manager.js';
import { StatementsService } from './statements.service.js';
import { commitStatementSchema, uploadStatementSchema } from './statements.schema.js';

export const statementsService = new StatementsService();

// Memory storage: the statement is never written to disk.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.statements.maxUploadBytes, files: 1, fields: 10 },
}).single('file');

/** Multer with its errors turned into our JSON errors. */
export function uploadStatementFile(req: AuthRequest, res: Response, next: NextFunction): void {
  upload(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        const mb = Math.round(config.statements.maxUploadBytes / (1024 * 1024));
        return next(new HttpError(413, 'FILE_TOO_LARGE', `The file is larger than ${mb} MB.`));
      }
      return next(errors.badRequest(err.message, 'BAD_UPLOAD'));
    }
    next(err as Error);
  });
}

function workspaceOf(req: AuthRequest): { workspaceId: string; userId: string } {
  if (!req.user?.workspaceId) throw errors.unauthorized('Not authenticated');
  return { workspaceId: req.user.workspaceId, userId: req.user.userId };
}

export const getConfig = asyncHandler(async (_req: AuthRequest, res: Response) => {
  res.json({
    reviewThreshold: config.statements.reviewThreshold,
    aiEnabled: config.statements.aiEnabled,
    maxUploadMb: Math.round(config.statements.maxUploadBytes / (1024 * 1024)),
    accepted: ['pdf', 'xlsx', 'xls', 'csv', 'jpg', 'png'],
  });
});

export const uploadStatement = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { workspaceId, userId } = workspaceOf(req);
  const file = (req as AuthRequest & { file?: Express.Multer.File }).file;
  if (!file || file.size === 0) throw errors.badRequest('Attach the statement file as "file".', 'FILE_REQUIRED');
  const input = uploadStatementSchema.parse(req.body ?? {});
  const created = await statementsService.startImport(workspaceId, userId, file, input);
  res.status(202).json({ import: created });
});

export const listImports = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { workspaceId } = workspaceOf(req);
  res.json({ imports: await statementsService.list(workspaceId) });
});

export const getImport = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { workspaceId } = workspaceOf(req);
  const { rows, ...imp } = await statementsService.get(workspaceId, req.params.id);
  res.json({ import: imp, rows: rows ?? [] });
});

export const commitImport = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { workspaceId, userId } = workspaceOf(req);
  const input = commitStatementSchema.parse(req.body ?? {});
  const result = await statementsService.commit(workspaceId, userId, req.params.id, input);
  if (result.imported > 0) await NL2SQLCacheManager.purgeWorkspace(workspaceId);
  res.status(201).json(result);
});

export const discardImport = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { workspaceId } = workspaceOf(req);
  await statementsService.discard(workspaceId, req.params.id);
  res.status(204).send();
});

export const listRules = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { workspaceId } = workspaceOf(req);
  res.json({ rules: await statementsService.listRules(workspaceId) });
});

export const deleteRule = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { workspaceId } = workspaceOf(req);
  await statementsService.deleteRule(workspaceId, req.params.id);
  res.status(204).send();
});

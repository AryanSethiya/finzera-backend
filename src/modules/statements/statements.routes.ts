import { Router } from 'express';
import { authMiddleware } from '../../core/middleware/auth.js';
import * as controller from './statements.controller.js';

const router = Router();
router.use(authMiddleware);

router.get('/config', controller.getConfig);
router.get('/rules', controller.listRules);
router.delete('/rules/:id', controller.deleteRule);

router.get('/', controller.listImports);
router.post('/', controller.uploadStatementFile, controller.uploadStatement);
router.get('/:id', controller.getImport);
router.post('/:id/import', controller.commitImport);
router.delete('/:id', controller.discardImport);

export const statementRoutes = router;

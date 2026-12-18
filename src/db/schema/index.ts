// Re-export all schema modules
export * from './core.js';
export * from './transactions.js';
export * from './statements.js';

// Convenience export for all tables
import { users } from './core.js';
import { workspaces } from './core.js';
import { workspaceMembers } from './core.js';
import { auditLogs } from './core.js';
import { schemaEmbeddings } from './core.js';
import { nl2sqlExamples } from './core.js';
import { nl2sqlCachedQueries } from './core.js';
import { nl2sqlAnalytics } from './core.js';
import { workspaceSyncHashes } from './core.js';
import { transactions } from './transactions.js';
import { categories } from './transactions.js';
import { accounts } from './transactions.js';
import { statementImports, statementImportRows, categoryRules } from './statements.js';

export const allTables = {
  users,
  workspaces,
  workspaceMembers,
  auditLogs,
  schemaEmbeddings,
  nl2sqlExamples,
  nl2sqlCachedQueries,
  nl2sqlAnalytics,
  workspaceSyncHashes,
  transactions,
  categories,
  accounts,
  statementImports,
  statementImportRows,
  categoryRules,
};

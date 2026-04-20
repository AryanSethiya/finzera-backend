import { Transaction, Account, Category } from '../../db/schema/transactions.js';

// Category types
export interface CategoryWithChildren extends Category {
  children?: CategoryWithChildren[];
}

export interface CreateCategoryInput {
  name: string;
  color?: string;
  icon?: string;
  parentId?: string;
  isSystem?: boolean;
}

export interface UpdateCategoryInput {
  name?: string;
  color?: string;
  icon?: string;
  parentId?: string | null;
  isSystem?: boolean;
}

// Account types
export interface CreateAccountInput {
  name: string;
  type: 'checking' | 'savings' | 'credit_card' | 'cash' | 'investment' | 'other';
  currency?: string;
  balance?: string;
  institution?: string;
  lastFourDigits?: string;
  isActive?: boolean;
}

export interface UpdateAccountInput {
  name?: string;
  type?: 'checking' | 'savings' | 'credit_card' | 'cash' | 'investment' | 'other';
  currency?: string;
  balance?: string;
  institution?: string | null;
  lastFourDigits?: string | null;
  isActive?: boolean;
}

// Transaction types
export interface CreateTransactionInput {
  accountId?: string;
  categoryId?: string;
  amount: string;
  currency?: string;
  type: 'income' | 'expense';
  description: string;
  merchant?: string;
  date: string;
  notes?: string;
  tags?: string[];
  receiptUrl?: string;
  isPending?: boolean;
  isRecurring?: boolean;
}

export interface UpdateTransactionInput {
  accountId?: string | null;
  categoryId?: string | null;
  amount?: string;
  currency?: string;
  type?: 'income' | 'expense';
  description?: string;
  merchant?: string | null;
  date?: string;
  notes?: string | null;
  tags?: string[] | null;
  receiptUrl?: string | null;
  isPending?: boolean;
  isRecurring?: boolean;
}

export interface GetTransactionsQuery {
  accountId?: string;
  categoryId?: string;
  type?: 'income' | 'expense';
  startDate?: string;
  endDate?: string;
  isPending?: boolean;
  limit?: number;
  offset?: number;
}

// Response types
export interface CategoryResponse {
  category: Category;
}

export interface CategoryListResponse {
  categories: Category[];
}

export interface CategoryTreeResponse {
  categories: CategoryWithChildren[];
}

export interface AccountResponse {
  account: Account;
}

export interface AccountListResponse {
  accounts: Account[];
}

export interface TransactionResponse {
  transaction: Transaction;
}

export interface TransactionListResponse {
  transactions: Transaction[];
  total: number;
}

// Summary types
export interface AccountBalanceSummary {
  accountId: string;
  accountName: string;
  balance: string;
  currency: string;
}

export interface CategorySummary {
  categoryId: string;
  categoryName: string;
  totalAmount: string;
  transactionCount: number;
}

export interface TransactionSummary {
  totalIncome: string;
  totalExpense: string;
  netAmount: string;
  transactionCount: number;
}

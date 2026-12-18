export type DefaultCategorySeed = {
  name: string;
  icon: string;
  color: string;
  isSystem: boolean;
  parentName?: string;
};

/**
 * Default categories seeded for every new workspace.
 *
 * Note: category names are unique per workspace. "Investments" is a top-level
 * group (with Stocks & Trading). Income returns use "Investment Income".
 */
export const DEFAULT_CATEGORIES: DefaultCategorySeed[] = [
  // Food & Dining
  { name: 'Food & Dining', icon: 'utensils', color: '#EF4444', isSystem: true },
  { name: 'Groceries', icon: 'shopping-cart', color: '#F59E0B', isSystem: true, parentName: 'Food & Dining' },
  { name: 'Restaurants', icon: 'coffee', color: '#10B981', isSystem: true, parentName: 'Food & Dining' },
  { name: 'Office Cafeteria', icon: 'building', color: '#F97316', isSystem: true, parentName: 'Food & Dining' },
  { name: 'Tea & Snacks', icon: 'cup', color: '#EAB308', isSystem: true, parentName: 'Food & Dining' },

  // Housing
  { name: 'Housing', icon: 'home', color: '#3B82F6', isSystem: true },
  { name: 'Rent', icon: 'key', color: '#6366F1', isSystem: true, parentName: 'Housing' },
  { name: 'Utilities', icon: 'zap', color: '#EC4899', isSystem: true, parentName: 'Housing' },

  // Transportation
  { name: 'Transportation', icon: 'car', color: '#8B5CF6', isSystem: true },
  { name: 'Fuel', icon: 'droplet', color: '#6B7280', isSystem: true, parentName: 'Transportation' },
  { name: 'Public Transport', icon: 'bus', color: '#374151', isSystem: true, parentName: 'Transportation' },
  { name: 'Cabs & Rides', icon: 'taxi', color: '#A855F7', isSystem: true, parentName: 'Transportation' },
  { name: 'Travel', icon: 'plane', color: '#0EA5E9', isSystem: true, parentName: 'Transportation' },

  // Shopping
  { name: 'Shopping', icon: 'shopping-bag', color: '#F43F5E', isSystem: true },

  // Entertainment
  { name: 'Entertainment', icon: 'film', color: '#14B8A6', isSystem: true },
  { name: 'Gaming', icon: 'gamepad', color: '#22D3EE', isSystem: true, parentName: 'Entertainment' },

  // Health & Medical
  { name: 'Health & Medical', icon: 'heart', color: '#DC2626', isSystem: true },
  { name: 'Pharmacy', icon: 'pill', color: '#FB7185', isSystem: true, parentName: 'Health & Medical' },

  // Friends & Family
  { name: 'Friends & Family', icon: 'users', color: '#D946EF', isSystem: true },
  { name: 'Loans', icon: 'hand-coins', color: '#C026D3', isSystem: true, parentName: 'Friends & Family' },
  { name: 'Friends & Splits', icon: 'split', color: '#E879F9', isSystem: true, parentName: 'Friends & Family' },
  { name: 'Gifts', icon: 'gift', color: '#F0ABFC', isSystem: true, parentName: 'Friends & Family' },

  // Investments (outflows / brokerage)
  { name: 'Investments', icon: 'pie-chart', color: '#7C3AED', isSystem: true },
  { name: 'Stocks & Trading', icon: 'trending-up', color: '#8B5CF6', isSystem: true, parentName: 'Investments' },

  // Income
  { name: 'Income', icon: 'wallet', color: '#10B981', isSystem: true },
  { name: 'Salary', icon: 'briefcase', color: '#059669', isSystem: true, parentName: 'Income' },
  { name: 'Freelance', icon: 'laptop', color: '#2563EB', isSystem: true, parentName: 'Income' },
  { name: 'Investment Income', icon: 'line-chart', color: '#047857', isSystem: true, parentName: 'Income' },

  // Transfers
  { name: 'Transfers', icon: 'arrow-left-right', color: '#64748B', isSystem: true },
];

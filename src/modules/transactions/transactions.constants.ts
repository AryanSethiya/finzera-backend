export const DEFAULT_CATEGORIES = [
  // Expense Categories
  { name: 'Food & Dining', icon: 'utensils', color: '#EF4444', isSystem: true },
  { name: 'Groceries', icon: 'shopping-cart', color: '#F59E0B', isSystem: true, parentName: 'Food & Dining' },
  { name: 'Restaurants', icon: 'coffee', color: '#10B981', isSystem: true, parentName: 'Food & Dining' },
  
  { name: 'Housing', icon: 'home', color: '#3B82F6', isSystem: true },
  { name: 'Rent', icon: 'key', color: '#6366F1', isSystem: true, parentName: 'Housing' },
  { name: 'Utilities', icon: 'zap', color: '#EC4899', isSystem: true, parentName: 'Housing' },
  
  { name: 'Transportation', icon: 'car', color: '#8B5CF6', isSystem: true },
  { name: 'Fuel', icon: 'droplet', color: '#6B7280', isSystem: true, parentName: 'Transportation' },
  { name: 'Public Transport', icon: 'bus', color: '#374151', isSystem: true, parentName: 'Transportation' },

  { name: 'Shopping', icon: 'shopping-bag', color: '#F43F5E', isSystem: true },
  { name: 'Entertainment', icon: 'film', color: '#14B8A6', isSystem: true },
  
  // Income Categories
  { name: 'Income', icon: 'trending-up', color: '#10B981', isSystem: true },
  { name: 'Salary', icon: 'briefcase', color: '#059669', isSystem: true, parentName: 'Income' },
  { name: 'Freelance', icon: 'laptop', color: '#2563EB', isSystem: true, parentName: 'Income' },
  { name: 'Investments', icon: 'pie-chart', color: '#7C3AED', isSystem: true, parentName: 'Income' },
];

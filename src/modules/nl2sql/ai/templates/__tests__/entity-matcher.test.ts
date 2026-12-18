import { describe, expect, it } from 'vitest';
import { findMentions, resolveName, scoreMention, withDescendants } from '../entity-matcher.js';

const cats = [
  { id: 'c1', name: 'Groceries', parentId: null },
  { id: 'c2', name: 'Food & Dining', parentId: null },
  { id: 'c3', name: 'Coffee Shops', parentId: 'c2' },
  { id: 'c4', name: 'Restaurants', parentId: 'c2' },
  { id: 'c5', name: 'Fast Food', parentId: 'c4' },
  { id: 'c6', name: 'Travel', parentId: null },
];

describe('entity-matcher', () => {
  it('scores verbatim, all-words and close-spelling mentions', () => {
    expect(scoreMention('how much on groceries?', cats[0])).toBe(1);
    expect(scoreMention('my grocery spend', cats[0])).toBe(1); // plural folding
    expect(scoreMention('dining and food last month', cats[1])).toBe(0.9);
    expect(scoreMention('spent on grocerys', cats[0])).toBe(1);
    expect(scoreMention('spent on grocries', cats[0])).toBe(0.75);
    expect(scoreMention('rent this month', cats[0])).toBe(0);
  });

  it('finds mentions best first', () => {
    const found = findMentions('coffee shops and travel', cats).map((m) => m.entity.id);
    expect(found).toEqual(['c3', 'c6']);
  });

  it('resolves model-chosen names and rejects unknown ones', () => {
    expect(resolveName('Groceries', cats)?.id).toBe('c1');
    expect(resolveName('groceries', cats)?.id).toBe('c1');
    expect(resolveName('Food and Dining', cats)?.id).toBe('c2');
    expect(resolveName('Utilities', cats)).toBeNull();
  });

  it('expands a category to all of its descendants', () => {
    expect(withDescendants('c2', cats).sort()).toEqual(['c2', 'c3', 'c4', 'c5']);
    expect(withDescendants('c6', cats)).toEqual(['c6']);
  });
});

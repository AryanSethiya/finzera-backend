/**
 * Suggest a category and a confidence for every statement row:
 *
 *   1. learned  - the user already filed this merchant (their corrections)
 *   2. rule     - a built-in keyword rule (Swiggy -> Restaurants, ...)
 *   3. llm      - the local model, for what is left, with its token probability
 *
 * Rows below the review threshold are shown to the user before import.
 */

import { extractMerchant, merchantKey } from './merchant.js';
import { matchKeywordRule } from './rules.js';
import type { CategoryLlm, LlmCategoryOption, LlmItem } from './llm-classifier.js';
import { logger } from '../../../utils/logger.js';

export type SuggestionSource = 'learned' | 'rule' | 'llm' | 'none';

export interface ClassifyInputRow {
  description: string;
  type: 'income' | 'expense';
  amount: string;
}

export interface CategoryInfo {
  id: string;
  name: string;
  parentId: string | null;
}

export interface LearnedRule {
  merchantKey: string;
  type: 'income' | 'expense';
  categoryId: string;
  hits: number;
}

export interface Suggestion {
  merchant: string;
  merchantKey: string;
  categoryId: string | null;
  confidence: number;
  source: SuggestionSource;
}

export interface ClassifyResult {
  suggestions: Suggestion[];
  warnings: string[];
}

export const LLM_CONFIDENCE_SCALE = 0.9;

const ANY_DIRECTION = /^(transfers|friends & family|friends & splits|loans|other|miscellaneous|uncategori[sz]ed)$/i;

/** Income, expense, or either, from the category's place in the tree. */
export function categoryKind(cat: CategoryInfo, byId: Map<string, CategoryInfo>): LlmCategoryOption['kind'] {
  let node: CategoryInfo | undefined = cat;
  for (let depth = 0; node && depth < 5; depth++) {
    if (/^income$/i.test(node.name)) return 'income';
    if (ANY_DIRECTION.test(node.name)) return 'any';
    node = node.parentId ? byId.get(node.parentId) : undefined;
  }
  return 'expense';
}

export interface ClassifyOptions {
  llm?: CategoryLlm | null;
  batchSize?: number;
  onProgress?: (done: number, total: number) => void | Promise<void>;
}

export async function classifyRows(
  rows: ClassifyInputRow[],
  categories: CategoryInfo[],
  learned: LearnedRule[],
  options: ClassifyOptions = {}
): Promise<ClassifyResult> {
  const warnings: string[] = [];
  const byId = new Map(categories.map((c) => [c.id, c]));
  const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
  const kinds = new Map(categories.map((c) => [c.id, categoryKind(c, byId)]));
  const learnedMap = new Map(learned.filter((r) => byId.has(r.categoryId)).map((r) => [`${r.merchantKey}|${r.type}`, r]));

  const fits = (categoryId: string, type: 'income' | 'expense'): boolean => {
    const kind = kinds.get(categoryId);
    return kind === 'any' || kind === type;
  };

  const suggestions: Suggestion[] = rows.map((row) => {
    const merchant = extractMerchant(row.description);
    const key = merchantKey(merchant || row.description);
    const base = { merchant, merchantKey: key };

    const rule = key ? learnedMap.get(`${key}|${row.type}`) : undefined;
    if (rule) {
      return { ...base, categoryId: rule.categoryId, confidence: Math.min(0.99, 0.9 + 0.02 * rule.hits), source: 'learned' as const };
    }

    const kw = matchKeywordRule(`${merchant} ${row.description}`, row.type);
    const kwCat = kw ? byName.get(kw.category.toLowerCase()) : undefined;
    if (kw && kwCat) {
      const ok = kw.typeMatches && fits(kwCat.id, row.type);
      return { ...base, categoryId: kwCat.id, confidence: ok ? 0.9 : 0.45, source: 'rule' as const };
    }

    return { ...base, categoryId: null, confidence: 0, source: 'none' as const };
  });

  // Model for the rest, one question per distinct merchant and direction.
  const pending = new Map<string, number[]>();
  suggestions.forEach((s, idx) => {
    if (s.source !== 'none') return;
    const groupKey = `${s.merchantKey || rows[idx].description.toLowerCase()}|${rows[idx].type}`;
    const list = pending.get(groupKey) ?? [];
    list.push(idx);
    pending.set(groupKey, list);
  });

  const total = pending.size;
  if (total > 0 && options.llm && categories.length > 0) {
    const options_: LlmCategoryOption[] = categories.map((c) => ({ name: c.name, kind: kinds.get(c.id) ?? 'expense' }));
    const examples = learned
      .sort((a, b) => b.hits - a.hits)
      .flatMap((r) => {
        const cat = byId.get(r.categoryId);
        return cat ? [{ merchant: r.merchantKey, category: cat.name }] : [];
      })
      .slice(0, 15);

    const groups = [...pending.values()];
    const batchSize = options.batchSize ?? 10;
    let done = 0;
    let failed = 0;
    for (let start = 0; start < groups.length; start += batchSize) {
      const batch = groups.slice(start, start + batchSize);
      const items: LlmItem[] = batch.map((idxs, n) => {
        const row = rows[idxs[0]];
        return { i: n + 1, type: row.type, amount: row.amount, merchant: suggestions[idxs[0]].merchant, description: row.description };
      });
      try {
        const answers = await options.llm.classify(items, options_, examples);
        for (const a of answers) {
          const idxs = batch[a.i - 1];
          if (!idxs || !a.category) continue;
          const cat = byName.get(a.category.toLowerCase());
          if (!cat) continue;
          const type = rows[idxs[0]].type;
          // A 3B model is often confidently wrong, so its probability is scaled
          // down: only answers it is about 90% sure of pass a 0.8 threshold.
          const confidence = Math.min(0.95, a.confidence * LLM_CONFIDENCE_SCALE) * (fits(cat.id, type) ? 1 : 0.5);
          for (const idx of idxs) {
            suggestions[idx] = { ...suggestions[idx], categoryId: cat.id, confidence: Math.round(confidence * 1000) / 1000, source: 'llm' };
          }
        }
      } catch (err) {
        failed += batch.length;
        logger.warn({ err }, 'statement classifier: model call failed');
      }
      done += batch.length;
      await options.onProgress?.(done, total);
    }
    if (failed > 0) {
      warnings.push('The AI categoriser could not be reached for some rows. Pick their categories yourself.');
    }
  } else if (total > 0 && !options.llm) {
    warnings.push('AI categorisation is off. Rows the rules could not place need a category from you.');
  }

  return { suggestions, warnings };
}

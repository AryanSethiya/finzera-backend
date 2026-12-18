/**
 * Match category and account names against the workspace's own lists.
 *
 * Used twice: before the model runs (to hint which names the question mentions)
 * and after (to turn the model's chosen name back into real ids). A name the
 * model returns that matches nothing here is treated as a hallucination.
 */

import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@db/connection.js';
import { accounts, categories } from '@db/schema/index.js';

export interface NamedEntity {
  id: string;
  name: string;
  parentId?: string | null;
}

export interface WorkspaceEntities {
  categories: NamedEntity[];
  accounts: NamedEntity[];
}

export interface EntityMatch {
  entity: NamedEntity;
  /** 1 = verbatim, 0.9 = all words, 0.75 = close spelling, 0.6 = one word of a multi-word name */
  score: number;
}

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function singular(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return token.slice(0, -3) + 'y';
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

function tokens(text: string): string[] {
  return normalize(text).split(' ').filter(Boolean).map(singular);
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function closeEnough(a: string, b: string): boolean {
  if (a === b) return true;
  const len = Math.min(a.length, b.length);
  if (len < 5) return false;
  return levenshtein(a, b) <= (len >= 8 ? 2 : 1);
}

const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'my', 'on', 'in', 'for', 'to', 'at']);

/**
 * Score how well `entity` is mentioned in `text`. Returns 0 for no match.
 */
export function scoreMention(text: string, entity: NamedEntity): number {
  const hay = ` ${tokens(text).join(' ')} `;
  const nameTokens = tokens(entity.name).filter((t) => !STOP.has(t));
  if (nameTokens.length === 0) return 0;

  if (hay.includes(` ${nameTokens.join(' ')} `)) return 1;

  const hayTokens = hay.trim().split(' ');
  if (nameTokens.length > 1 && nameTokens.every((t) => hayTokens.includes(t))) return 0.9;

  if (nameTokens.every((t) => hayTokens.some((h) => closeEnough(h, t)))) return 0.75;

  // One distinctive word of a multi-word name ("cabs" for "Cabs & Rides").
  // Only good enough for a hint to the model, never for picking an entity.
  if (nameTokens.length > 1 && nameTokens.some((t) => t.length >= 3 && hayTokens.includes(t))) return 0.6;

  return 0;
}

/** All entities mentioned in the text, best first. */
export function findMentions(text: string, entities: NamedEntity[], minScore = 0.75): EntityMatch[] {
  return entities
    .map((entity) => ({ entity, score: scoreMention(text, entity) }))
    .filter((m) => m.score >= minScore)
    .sort((a, b) => b.score - a.score || b.entity.name.length - a.entity.name.length);
}

/**
 * Resolve a name the model chose back to one entity. Exact (normalized) name
 * wins; otherwise the best close match, if there is exactly one.
 */
export function resolveName(name: string, entities: NamedEntity[]): NamedEntity | null {
  const target = tokens(name).join(' ');
  if (!target) return null;
  const exact = entities.filter((e) => tokens(e.name).join(' ') === target);
  if (exact.length >= 1) return exact[0];

  const matches = findMentions(name, entities, 0.9);
  if (matches.length === 0) return null;
  if (matches.length > 1 && matches[0].score === matches[1].score) return null; // ambiguous
  return matches[0].entity;
}

/** A category id plus all of its descendants (so "Food" includes "Food > Coffee"). */
export function withDescendants(rootId: string, all: NamedEntity[]): string[] {
  const ids = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of all) {
      if (e.parentId && ids.has(e.parentId) && !ids.has(e.id)) {
        ids.add(e.id);
        grew = true;
      }
    }
  }
  return [...ids];
}

export async function loadWorkspaceEntities(workspaceId: string): Promise<WorkspaceEntities> {
  const [cats, accts] = await Promise.all([
    db
      .select({ id: categories.id, name: categories.name, parentId: categories.parentId })
      .from(categories)
      .where(and(eq(categories.workspaceId, workspaceId), isNull(categories.deletedAt))),
    db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), isNull(accounts.deletedAt))),
  ]);
  return { categories: cats, accounts: accts };
}

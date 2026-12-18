import { describe, expect, it } from 'vitest';
import { envBool } from '../env.js';

describe('envBool', () => {
  it.each([
    ['false', false], ['FALSE', false], ['0', false], ['no', false], ['off', false],
    ['true', true], ['True', true], ['1', true], ['yes', true], ['on', true], [' true ', true],
  ])('"%s" -> %s', (raw, want) => {
    expect(envBool(!want).parse(raw)).toBe(want);
  });

  it('uses the default when unset or blank', () => {
    expect(envBool(true).parse(undefined)).toBe(true);
    expect(envBool(false).parse('')).toBe(false);
  });

  it('rejects anything else instead of guessing', () => {
    expect(envBool(false).safeParse('maybe').success).toBe(false);
  });
});

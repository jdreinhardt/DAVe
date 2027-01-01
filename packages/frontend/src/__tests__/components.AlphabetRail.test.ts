import { describe, it, expect } from 'vitest';
import { fitLetters } from '../components/AlphabetRail';
import type { RailEntry } from '../lib/contactList';

const rail = (present: string): RailEntry[] =>
  [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'].map((letter) => ({
    letter,
    present: present.includes(letter),
    target: letter,
  }));
const letters = (es: RailEntry[]) => es.map((e) => e.letter).join('');

describe('fitLetters', () => {
  it('shows every letter when there is room', () => {
    expect(letters(fitLetters(rail('BH'), 27))).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ#');
  });

  it('never skips a letter in use to make room, and fills with empty ones', () => {
    const out = fitLetters(rail('BHJLT'), 13);
    expect(out).toHaveLength(13);
    for (const l of 'BHJLT') expect(letters(out)).toContain(l);
  });

  it('thins the letters in use only when they alone do not fit', () => {
    expect(letters(fitLetters(rail('ABCDEFGH'), 4))).toBe('ACEG');
  });
});

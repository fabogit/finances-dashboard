import { toNameKey } from './name-key.js';

describe('toNameKey (D-79, D-110)', () => {
  it('ignores case and surrounding spaces, so "Home", "home " and " HOME" collide', () => {
    expect(toNameKey('Home')).toBe('home');
    expect(toNameKey('home ')).toBe('home');
    expect(toNameKey(' HOME')).toBe('home');
  });

  it('trims tabs, newlines and non-breaking spaces too', () => {
    expect(toNameKey('\tHome\n')).toBe('home');
    expect(toNameKey(' Home ')).toBe('home');
  });

  it('keeps the spaces inside the name', () => {
    expect(toNameKey('Casa  Mia')).toBe('casa  mia');
    expect(toNameKey('Casa  Mia')).not.toBe(toNameKey('Casa Mia'));
  });

  it('lowers accented letters', () => {
    expect(toNameKey('Città')).toBe(toNameKey('CITTÀ'));
  });
});

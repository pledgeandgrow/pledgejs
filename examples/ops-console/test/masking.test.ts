import { describe, expect, it } from 'vitest';
import { maskEmail, maskName, maskPhone, maskText } from '../app/lib/masking';

describe('display masking', () => {
  it('emails keep the first letters and TLD only, at a fixed width', () => {
    expect(maskEmail('ada.lovelace@example.com')).toBe('a•••@e•••.com');
    expect(maskEmail('b@x.io')).toBe('b•••@x•••.io');
    // Same width whatever the length: the mask does not disclose it.
    expect(maskEmail('averyveryverylongname@example.com').length).toBe(maskEmail('ab@example.com').length);
    expect(maskEmail('not-an-email')).toBe('•••••••• (hidden)');
    expect(maskEmail(null)).toBe('—');
  });

  it('phones keep the last two digits', () => {
    expect(maskPhone('+1 202 555 0142')).toBe('••••••42');
    expect(maskPhone('12')).toBe('••••••');
    expect(maskPhone(undefined)).toBe('—');
  });

  it('names keep initials, free text nothing', () => {
    expect(maskName('Ada  Lovelace')).toBe('A•• L••');
    expect(maskName('Émile Zola')).toBe('É•• Z••');
    expect(maskText('10 Downing Street')).toBe('•••••••• (hidden)');
    expect(maskText('')).toBe('—');
  });
});

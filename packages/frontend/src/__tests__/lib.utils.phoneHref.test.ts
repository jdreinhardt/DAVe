import { describe, it, expect } from 'vitest';
import { phoneHref } from '../lib/utils';

describe('phoneHref', () => {
  it('drops the spaces a tel: URI may not hold, keeping the visual separators it may', () => {
    expect(phoneHref('tel', '+1 (555) 123-4567')).toBe('tel:+1(555)123-4567');
    expect(phoneHref('sms', ' 555 123 4567 ')).toBe('sms:5551234567');
  });

  it('writes an extension as ;ext=, and leaves it off a message', () => {
    expect(phoneHref('tel', '555-1234 x89')).toBe('tel:555-1234;ext=89');
    expect(phoneHref('tel', '555-1234 ext. 89')).toBe('tel:555-1234;ext=89');
    expect(phoneHref('sms', '555-1234 x89')).toBe('sms:555-1234');
  });
});

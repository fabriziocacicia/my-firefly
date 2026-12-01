import { expect, it } from 'bun:test';

it('deliberately fails so CI must fail on this branch (do not merge)', () => {
  expect(1).toBe(2);
});

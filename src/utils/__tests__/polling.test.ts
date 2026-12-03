import { afterEach, describe, expect, it, jest } from 'bun:test';
import { setImmediate } from 'node:timers/promises';
import { pollUntil } from '../polling';

describe('pollUntil', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('rejects with the error the condition throws, and stops checking', async () => {
    jest.useFakeTimers();
    let checks = 0;
    const failure = new Error('status request failed');
    const poll = pollUntil(
      async () => {
        checks++;
        throw failure;
      },
      { interval: 1000 },
    );

    jest.advanceTimersByTime(1000);

    await expect(poll).rejects.toBe(failure);
    expect({ checks, timers: jest.getTimerCount() }).toEqual({
      checks: 1,
      timers: 0,
    });
  });

  it('rejects with Timeout when the condition never returns a value', async () => {
    jest.useFakeTimers();
    const poll = pollUntil(async () => undefined, {
      interval: 1000,
      timeout: 2500,
    });

    jest.advanceTimersByTime(2000);
    await setImmediate();
    expect(Bun.peek.status(poll)).toBe('pending');

    jest.advanceTimersByTime(1000);
    await expect(poll).rejects.toThrow('Timeout');
    expect(jest.getTimerCount()).toBe(0);
  });
});

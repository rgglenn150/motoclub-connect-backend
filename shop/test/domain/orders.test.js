import { expect } from '../expect.js';
import {
  balanceOf,
  canMoveStage,
  isLate,
  ORDER_STAGES,
  piecesToPrint,
} from '../../domain/orders.js';

it('moves freely between open stages; a cancelled order only reopens', () => {
  const next = Object.fromEntries(
    ORDER_STAGES.map((from) => [
      from,
      ORDER_STAGES.filter((to) => canMoveStage(from, to)),
    ])
  );
  expect(next).toEqual({
    todo: ['ready', 'delivered', 'cancelled'],
    ready: ['todo', 'delivered', 'cancelled'],
    delivered: ['todo', 'ready', 'cancelled'],
    cancelled: ['todo'],
  });
});
it('is late from the day after the due date, while still open', () => {
  expect(isLate({ stage: 'todo', dueDate: '2026-12-26' }, '2026-12-27')).toBe(
    true
  );
  expect(isLate({ stage: 'ready', dueDate: '2026-12-26' }, '2026-12-27')).toBe(
    true
  );
  expect(isLate({ stage: 'todo', dueDate: '2026-12-27' }, '2026-12-27')).toBe(
    false
  );
  expect(isLate({ stage: 'todo', dueDate: null }, '2026-12-27')).toBe(false);
  for (const stage of ['delivered', 'cancelled'])
    expect(isLate({ stage, dueDate: '2026-01-01' }, '2026-12-27')).toBe(false);
});
it('counts the pieces still to print, never below zero', () => {
  expect([
    piecesToPrint(10, 0),
    piecesToPrint(10, 8),
    piecesToPrint(10, 11),
  ]).toEqual([10, 2, 0]);
});
describe('balance', () => {
  const got = (amount, cancelled = false) => ({
    kind: 'received',
    amount,
    cancelledAt: cancelled ? new Date() : null,
  });
  const back = (amount) => ({ kind: 'returned', amount, cancelledAt: null });
  it('follows the worked example (SC-001)', () => {
    expect(balanceOf(62_000, [])).toEqual({
      kept: 0,
      balance: 62_000,
      state: 'unpaid',
    });
    expect(balanceOf(62_000, [got(30_000)])).toEqual({
      kept: 30_000,
      balance: 32_000,
      state: 'partly',
    });
    expect(balanceOf(62_000, [got(30_000), got(32_000)])).toEqual({
      kept: 62_000,
      balance: 0,
      state: 'paid',
    });
  });
  it('counts returned money and ignores cancelled payments', () => {
    expect(
      balanceOf(62_000, [got(30_000), back(10_000), got(99, true)])
    ).toEqual({ kept: 20_000, balance: 42_000, state: 'partly' });
    expect(balanceOf(62_000, [got(30_000), back(30_000)]).state).toBe('unpaid');
  });
  it('treats a gift and an overpayment as paid', () => {
    expect(balanceOf(0, []).state).toBe('paid');
    expect(balanceOf(100, [got(150)])).toEqual({
      kept: 150,
      balance: -50,
      state: 'paid',
    });
  });
});

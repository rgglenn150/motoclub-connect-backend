export const ORDER_STAGES = ['todo', 'ready', 'delivered', 'cancelled'];

/** The owner may move an order back after a mistake. A cancelled order can only be reopened. */
export const canMoveStage = (from, to) =>
  from !== to && (from !== 'cancelled' || to === 'todo');

/** Days compare correctly as text, because they are written year first. */
export const isLate = (order, today) =>
  (order.stage === 'todo' || order.stage === 'ready') &&
  order.dueDate !== null &&
  order.dueDate < today;

export const piecesToPrint = (quantity, good) => Math.max(quantity - good, 0);

export function balanceOfKept(price, kept) {
  const balance = price - kept;
  return {
    kept,
    balance,
    state: balance <= 0 ? 'paid' : kept > 0 ? 'partly' : 'unpaid',
  };
}

export const balanceOf = (price, payments) =>
  balanceOfKept(
    price,
    payments.reduce(
      (sum, p) =>
        p.cancelledAt
          ? sum
          : sum + (p.kind === 'received' ? p.amount : -p.amount),
      0
    )
  );

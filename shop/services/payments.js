import { balanceOf } from '../domain/orders.js';
import { formatMoney } from '../domain/units.js';
import { done, invalid, refuse } from '../result.js';
import { cancelSchema, check, paymentSchema } from '../validation.js';
import { paymentEntry, record } from './history.js';
import { shopToday } from './settings.js';

export async function recordPayment(records, input, today) {
  const parsed = check(paymentSchema, input);
  if (!parsed.ok) return parsed;
  const payment = parsed.data;
  if (payment.paidOn > (today ?? (await shopToday(records)))) {
    return invalid({ paidOn: "Can't be in the future" });
  }
  const [saved] = await records.find('payments', {
    requestKey: payment.requestKey,
  });
  if (saved) return done({ id: saved.id });

  const order = await records.get('orders', payment.orderId);
  if (!order) return refuse('not_found', 'This order no longer exists.');
  const quote = await records.get('quotes', order.quoteId);
  const { kept } = balanceOf(
    quote.finalPrice,
    await records.find('payments', { orderId: order.id })
  );
  if (payment.kind === 'returned' && payment.amount > kept) {
    return invalid({
      amount: `You have only kept ${formatMoney(kept, quote.currencySymbol)} of this order's payments`,
    });
  }
  const id = await records.insert('payments', payment);
  await record(
    records,
    paymentEntry(`payment.${payment.kind}`, payment, quote)
  );
  return done({ id });
}

export async function cancelPayment(records, id, input) {
  const parsed = check(cancelSchema, input);
  if (!parsed.ok) return parsed;
  const payment = await records.get('payments', id);
  if (!payment) return refuse('not_found', 'This payment no longer exists.');
  if (payment.cancelledAt) {
    return refuse('not_allowed', 'This payment is already cancelled.');
  }
  const others = (
    await records.find('payments', { orderId: payment.orderId })
  ).filter((other) => other.id !== id);
  if (balanceOf(0, others).kept < 0) {
    return refuse(
      'not_allowed',
      'More would then be given back than you received. Cancel the money given back first.'
    );
  }
  await records.cancel('payments', id, parsed.data.reason);
  const { quoteId } = await records.get('orders', payment.orderId);
  await record(
    records,
    paymentEntry(
      'payment.cancelled',
      payment,
      await records.get('quotes', quoteId),
      { reason: parsed.data.reason }
    )
  );
  return done(null);
}

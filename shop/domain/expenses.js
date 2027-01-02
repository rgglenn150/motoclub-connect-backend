/**
 * The kinds of expenses (Weeboo-3D-App spec 009). Filament, supplies, packaging, electricity and the
 * printer are already in the cost of each print or order, so they don't lower the profit again.
 */
export const EXPENSE_KINDS = {
  filament: { label: 'Filament', lowersProfit: false },
  supplies: { label: 'Supplies', lowersProfit: false },
  packaging: { label: 'Packaging', lowersProfit: false },
  electricity: { label: 'Electricity bill', lowersProfit: false },
  printer: { label: 'Printer and repairs', lowersProfit: false },
  tools: { label: 'Tools', lowersProfit: true },
  shipping: { label: 'Shipping', lowersProfit: true },
  fees: { label: 'Fees and subscriptions', lowersProfit: true },
  other: { label: 'Other', lowersProfit: true },
};
export const lowersProfit = (kind) => EXPENSE_KINDS[kind].lowersProfit;

import { by, fold, matcher } from './search.js';

export async function suggestCustomers(records, search) {
  if (search.trim() === '') return [];
  const matches = matcher(search);
  return (await records.find('customers'))
    .filter((customer) => matches(customer.name))
    .sort(
      by(
        (c) => fold(c.name),
        (c) => c.id
      )
    )
    .slice(0, 8)
    .map(({ id, name, contactLink }) => ({ id, name, contactLink }));
}

import { done, refuse } from '../result.js';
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

const NO_NAME = 'To be filled in';

/** The customer with this name, or a new one. Without a name, one customer that stands for "not known yet". */
export async function customerNamed(records, name = NO_NAME) {
  const wanted = fold(name.trim());
  const [found, another] = (await records.find('customers')).filter(
    (customer) => fold(customer.name.trim()) === wanted
  );
  if (another && name !== NO_NAME) {
    return refuse(
      'not_allowed',
      'More than one customer has this name. Leave it out, and pick one in the shop.'
    );
  }
  return done(found ? { id: found.id } : { name, contactLink: null });
}

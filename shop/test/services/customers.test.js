import { expect } from '../expect.js';
import { suggestCustomers, temporaryDb } from '../support.js';

const t = temporaryDb();
it('suggests by any part of the name, whatever the capitals (US4 AC7)', async () => {
  await t.raw.collection('customers').insertMany(
    ['Ñora Sample', 'Ben Sample', '100% Test_Shop'].map((name, index) => ({
      _id: index + 1,
      name,
      contactLink: null,
      createdAt: new Date(),
    }))
  );
  const names = async (text) =>
    (await suggestCustomers(t.db, text)).map((c) => c.name);
  expect(await names('ñora')).toEqual(['Ñora Sample']);
  expect(await names('sample')).toEqual(['Ben Sample', 'Ñora Sample']);
  expect(await names('%')).toEqual(['100% Test_Shop']);
  expect(await names('  ')).toEqual([]);
});

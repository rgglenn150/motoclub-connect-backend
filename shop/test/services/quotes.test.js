import { expect, each } from '../expect.js';
import {
  addSpool,
  addSupply,
  archiveSpool,
  archiveSupply,
  buySupply,
  data,
  deleteQuote,
  editSpool,
  editSupply,
  getQuote,
  listQuotes,
  sampleQuote,
  sampleSpool,
  sampleSupply,
  saveQuote,
  saveSettings,
  setQuoteStatus,
  temporaryDb,
} from '../support.js';

const t = temporaryDb();
const spool = async (changes = {}) =>
  data(await addSpool(t.db, { ...sampleSpool, ...changes })).id;
const save = async (input) => data(await saveQuote(t.db, input)).id;
const read = async (id) => {
  const q = await getQuote(t.db, id);
  if (!q) throw new Error('no quote');
  return q;
};

describe('saving', () => {
  it('stores the worked example, calculated on the server', async () => {
    const q = await read(await save(sampleQuote(await spool())));
    expect(q).toMatchObject({
      status: 'draft',
      customer: { name: 'Sample Customer' },
      filamentCost: 19_045,
      electricityCost: 1_488,
      wearCost: 4_040,
      failureCost: 2_457,
      totalCost: 27_030,
      suggestedPrice: 55_000,
      finalPrice: 55_000,
      filaments: [
        { spoolLabel: 'PLA Basic, Green', cost: 19_045, spoolPrice: 80_000 },
      ],
    });
  });
  it("keeps the owner's own price, even 0", async () => {
    const id = await spool();
    expect(
      (await read(await save(sampleQuote(id, { finalPrice: 20_000 }))))
        .finalPrice
    ).toBe(20_000);
    expect(
      (await read(await save(sampleQuote(id, { finalPrice: 0 })))).finalPrice
    ).toBe(0);
  });
  it('saves nothing when something is wrong', async () => {
    const id = await spool();
    const bad = await saveQuote(
      t.db,
      sampleQuote(id, {
        title: '',
        quantity: 0,
        printMinutes: 0,
        customer: { name: '', contactLink: 'javascript:alert(1)' },
        filaments: [{ spoolId: id, gramsPerPiece: 0 }],
      })
    );
    expect(bad).toMatchObject({
      error: 'invalid',
      fields: {
        title: expect.any(String),
        quantity: expect.any(String),
        printMinutes: expect.any(String),
        'customer.name': expect.any(String),
        'customer.contactLink': expect.any(String),
        'filaments.0.gramsPerPiece': expect.any(String),
      },
    });
    expect(await saveQuote(t.db, sampleQuote(999))).toMatchObject({
      fields: { 'filaments.0.spoolId': expect.any(String) },
    });
    expect(
      await saveQuote(t.db, sampleQuote(id, { filaments: [] }))
    ).toMatchObject({ error: 'invalid' });
    expect([await t.all('quotes'), await t.all('customers')]).toEqual([[], []]);
  });
  it('uses a picked customer without making a copy (US4 AC7)', async () => {
    const id = await spool();
    const first = await read(await save(sampleQuote(id)));
    await save(sampleQuote(id, { customer: { id: first.customer.id } }));
    expect(await t.all('customers')).toHaveLength(1);
    expect(
      await saveQuote(t.db, sampleQuote(id, { customer: { id: 99 } }))
    ).toMatchObject({ fields: { 'customer.name': expect.any(String) } });
  });
  it('refuses an archived spool in a new quote but keeps it in an old one (US3 AC5)', async () => {
    const id = await spool();
    const quote = await save(sampleQuote(id));
    data(await archiveSpool(t.db, id));
    expect((await saveQuote(t.db, sampleQuote(id))).ok).toBe(false);
    data(
      await saveQuote(
        t.db,
        sampleQuote(id, { id: quote, title: 'New title', rates: 'keep' })
      )
    );
    expect(await read(quote)).toMatchObject({
      title: 'New title',
      filaments: [{ spoolLabel: 'PLA Basic, Green' }],
    });
  });
});

describe('saved quotes keep their numbers (SC-003)', () => {
  const changeEverything = async (spoolId) => {
    data(
      await saveSettings(t.db, {
        electricityPerKwh: 9_900,
        printerWatts: 900,
        wearPerHour: 9_900,
        failureBp: 5_000,
        markupBp: 30_000,
        timePerHour: 99_900,
        minimumPrice: 500_000,
        roundingStep: 7,
        currencySymbol: '$',
      })
    );
    data(
      await editSpool(t.db, spoolId, {
        ...sampleSpool,
        price: 250_000,
        color: 'Red',
        netWeight: 75_000,
      })
    );
  };
  it('does not change after rate and spool changes', async () => {
    const id = await spool();
    const quote = await save(sampleQuote(id, { designMinutes: 60 }));
    const before = await read(quote);
    await changeEverything(id);
    expect(await read(quote)).toEqual(before);
  });
  it('keeps saved rates when edited, and uses the current price only for a newly added spool (US4 AC4)', async () => {
    const id = await spool();
    const quote = await save(sampleQuote(id));
    await changeEverything(id);
    const other = await spool({ color: 'Orange', price: 100_000 });
    data(
      await saveQuote(
        t.db,
        sampleQuote(id, {
          id: quote,
          quantity: 2,
          rates: 'keep',
          filaments: [
            { spoolId: id, gramsPerPiece: 23_806 },
            { spoolId: other, gramsPerPiece: 1_000 },
          ],
        })
      )
    );
    expect(await read(quote)).toMatchObject({
      electricityPerKwh: 1_700,
      currencySymbol: '₱',
      electricityCost: 2_976,
      filaments: [
        { spoolPrice: 80_000, cost: 38_090 },
        { spoolPrice: 100_000, cost: 2_000 },
      ],
    });
  });
  it('takes the current rates when asked', async () => {
    const id = await spool();
    const quote = await save(sampleQuote(id));
    await changeEverything(id);
    data(
      await saveQuote(t.db, sampleQuote(id, { id: quote, rates: 'current' }))
    );
    expect(await read(quote)).toMatchObject({
      electricityPerKwh: 9_900,
      currencySymbol: '$',
      filaments: [{ spoolPrice: 250_000, spoolLabel: 'PLA Basic, Red' }],
    });
  });
});

describe('status', () => {
  each([
    [[], 'sent', true],
    [[], 'accepted', true],
    [[], 'declined', true],
    [[], 'draft', false],
    [['sent'], 'accepted', true],
    [['sent'], 'declined', true],
    [['sent'], 'draft', false],
    [['accepted'], 'declined', false],
    [['accepted'], 'sent', false],
    [['declined'], 'accepted', false],
  ])('after %j, to %s: %s (FR-013)', async (path, to, allowed) => {
    const id = await save(sampleQuote(await spool()));
    for (const step of path) data(await setQuoteStatus(t.db, id, step));
    const before = (await read(id)).status;
    const result = await setQuoteStatus(t.db, id, to);
    expect(result.ok).toBe(allowed);
    if (!result.ok) expect(result.error).toBe('not_allowed');
    expect((await read(id)).status).toBe(allowed ? to : before);
  });
  it('locks decided quotes (US4 AC5)', async () => {
    const spoolId = await spool();
    for (const status of ['accepted', 'declined']) {
      const id = await save(sampleQuote(spoolId));
      data(await setQuoteStatus(t.db, id, status));
      expect(
        await saveQuote(
          t.db,
          sampleQuote(spoolId, { id, title: 'Changed', rates: 'keep' })
        )
      ).toMatchObject({ error: 'locked' });
      expect((await read(id)).title).toBe('Brick stamp');
    }
  });
  it('lets a sent quote be edited and stay sent', async () => {
    const spoolId = await spool();
    const id = await save(sampleQuote(spoolId));
    data(await setQuoteStatus(t.db, id, 'sent'));
    data(
      await saveQuote(
        t.db,
        sampleQuote(spoolId, { id, title: 'Changed', rates: 'keep' })
      )
    );
    expect(await read(id)).toMatchObject({
      status: 'sent',
      title: 'Changed',
      sentAt: expect.any(Date),
    });
  });
});

describe('deleting (US4 AC9)', () => {
  it('removes a draft and never reuses its number', async () => {
    const spoolId = await spool();
    const id = await save(sampleQuote(spoolId));
    data(await deleteQuote(t.db, id));
    expect(await getQuote(t.db, id)).toBeNull();
    expect(await t.all('quotes')).toEqual([]);
    expect(await save(sampleQuote(spoolId))).toBe(id + 1);
  });
  it('refuses an accepted quote, and deletes the others (003 FR-023)', async () => {
    const spoolId = await spool();
    for (const status of ['sent', 'accepted', 'declined']) {
      const id = await save(sampleQuote(spoolId));
      data(await setQuoteStatus(t.db, id, status));
      if (status === 'accepted') {
        expect(await deleteQuote(t.db, id)).toMatchObject({
          error: 'not_allowed',
        });
        expect((await read(id)).status).toBe(status);
      } else {
        data(await deleteQuote(t.db, id));
        expect(await getQuote(t.db, id)).toBeNull();
      }
    }
    expect(await deleteQuote(t.db, 999)).toMatchObject({ error: 'not_found' });
  });
});

it('searches customer or title and filters by status (US4 AC6)', async () => {
  const id = await spool();
  await save(
    sampleQuote(id, {
      title: 'Vase',
      customer: { name: 'Ana Test', contactLink: null },
    })
  );
  const hook = await save(
    sampleQuote(id, {
      title: 'Hook 100%',
      customer: { name: 'Ben Test', contactLink: 'https://example.com/ben' },
    })
  );
  data(await setQuoteStatus(t.db, hook, 'sent'));
  const titles = async (filter) =>
    (await listQuotes(t.db, filter)).map((q) => q.title);
  expect(await titles({})).toEqual(['Hook 100%', 'Vase']);
  expect(await titles({ search: 'ANA' })).toEqual(['Vase']);
  expect(await titles({ search: 'hook' })).toEqual(['Hook 100%']);
  expect(await titles({ search: '%' })).toEqual(['Hook 100%']);
  expect(await titles({ status: 'sent' })).toEqual(['Hook 100%']);
  expect(await titles({ search: 'ana', status: 'sent' })).toEqual([]);
});

describe('supplies in quotes (002)', () => {
  const supply = async (changes = {}) =>
    data(await addSupply(t.db, { ...sampleSupply, ...changes })).id;
  const details = {
    name: 'Key ring, 25 mm',
    group: 'Keychains',
    packPrice: 15_000,
    packSize: 10_000,
    lowLevel: null,
    buyingLink: null,
  };
  const keychain = (spoolId, supplies, changes = {}) =>
    sampleQuote(spoolId, {
      title: 'Clicker keychain',
      quantity: 10,
      printMinutes: 45,
      filaments: [{ spoolId, gramsPerPiece: 1_200 }],
      supplies,
      ...changes,
    });

  it('stores the worked example (SC-001)', async () => {
    const ring = await supply(),
      key = await supply({
        name: 'Switch',
        packPrice: 60_000,
        packSize: 5_000,
      });
    const q = await read(
      await save(
        keychain(await spool(), [
          { supplyId: ring, amountPerPiece: 100 },
          { supplyId: key, amountPerPiece: 100 },
        ])
      )
    );
    expect(q).toMatchObject({
      suppliesCost: 13_500,
      totalCost: 30_834,
      suggestedPrice: 62_000,
      supplies: [
        { name: 'Key ring, 25 mm', unit: 'piece', cost: 1_500 },
        { name: 'Switch', cost: 12_000 },
      ],
    });
  });
  it('needs none', async () =>
    expect(await read(await save(sampleQuote(await spool())))).toMatchObject({
      suppliesCost: 0,
      supplies: [],
      suggestedPrice: 55_000,
    }));
  it('refuses impossible supplies and saves nothing', async () => {
    const id = await supply(),
      s = await spool();
    for (const [bad, field] of [
      [{ supplyId: id, amountPerPiece: 0 }, 'amountPerPiece'],
      [{ supplyId: id, amountPerPiece: 150 }, 'amountPerPiece'],
      [{ supplyId: 99, amountPerPiece: 100 }, 'supplyId'],
    ])
      expect(await saveQuote(t.db, keychain(s, [bad]))).toMatchObject({
        error: 'invalid',
        fields: { [`supplies.0.${field}`]: expect.any(String) },
      });
    expect(await listQuotes(t.db, {})).toEqual([]);
  });
  it('keeps names and prices after a purchase, rename and archive (US2 AC5)', async () => {
    const id = await supply();
    const quote = await save(
      keychain(await spool(), [{ supplyId: id, amountPerPiece: 100 }])
    );
    const before = await read(quote);
    data(
      await buySupply(t.db, id, {
        packs: 1,
        packSize: 10_000,
        packPrice: 99_000,
      })
    );
    data(
      await editSupply(t.db, id, {
        ...details,
        name: 'Renamed',
        packPrice: 77_000,
      })
    );
    data(await archiveSupply(t.db, id));
    expect(await read(quote)).toEqual(before);
  });
  it('keeps saved prices when edited, unless current ones are asked for (US2 AC6)', async () => {
    const id = await supply(),
      s = await spool();
    const quote = await save(
      keychain(s, [{ supplyId: id, amountPerPiece: 100 }])
    );
    data(
      await editSupply(t.db, id, {
        ...details,
        name: 'Renamed',
        packPrice: 30_000,
      })
    );
    const magnet = await supply({ name: 'Magnet', packPrice: 20_000 });
    data(
      await saveQuote(
        t.db,
        keychain(
          s,
          [
            { supplyId: id, amountPerPiece: 200 },
            { supplyId: magnet, amountPerPiece: 100 },
          ],
          { id: quote, rates: 'keep' }
        )
      )
    );
    expect((await read(quote)).supplies).toMatchObject([
      { name: 'Key ring, 25 mm', cost: 3_000 },
      { name: 'Magnet', cost: 2_000 },
    ]);
    data(
      await saveQuote(
        t.db,
        keychain(s, [{ supplyId: id, amountPerPiece: 200 }], {
          id: quote,
          rates: 'current',
        })
      )
    );
    expect((await read(quote)).supplies).toMatchObject([
      { name: 'Renamed', cost: 6_000 },
    ]);
  });
  it('refuses an archived supply in a new quote but keeps it in an old one (US3 AC3)', async () => {
    const id = await supply(),
      s = await spool();
    const quote = await save(
      keychain(s, [{ supplyId: id, amountPerPiece: 100 }])
    );
    data(await archiveSupply(t.db, id));
    expect(
      await saveQuote(
        t.db,
        keychain(s, [{ supplyId: id, amountPerPiece: 100 }])
      )
    ).toMatchObject({ fields: { 'supplies.0.supplyId': expect.any(String) } });
    expect(
      (
        await saveQuote(
          t.db,
          keychain(s, [{ supplyId: id, amountPerPiece: 100 }], {
            id: quote,
            rates: 'keep',
          })
        )
      ).ok
    ).toBe(true);
  });
  it('removes them with a deleted draft', async () => {
    const quote = await save(
      keychain(await spool(), [
        { supplyId: await supply(), amountPerPiece: 100 },
      ])
    );
    data(await deleteQuote(t.db, quote));
    expect(await t.all('quotes')).toEqual([]);
  });
});

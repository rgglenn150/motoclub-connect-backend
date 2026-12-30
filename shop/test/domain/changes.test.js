import {
  changesOf,
  QUOTE_DETAILS,
  SETTING_DETAILS,
  SPOOL_DETAILS,
  SUPPLY_DETAILS,
} from '../../domain/changes.js';
import { expect } from '../expect.js';

const spool = {
  material: 'PLA Basic',
  color: 'Green',
  brand: null,
  price: 80_000,
  netWeight: 100_000,
};

describe('changed details (007 FR-005)', () => {
  it('shows the old and new value, in the words of the shop', () => {
    const after = {
      ...spool,
      price: 75_000,
      brand: 'Bambu',
      netWeight: 50_050,
      colorHex: '#22c55e',
    };
    expect(changesOf(spool, after, SPOOL_DETAILS, '₱')).toEqual([
      { label: 'Color code', from: 'none', to: '#22c55e' },
      { label: 'Brand', from: 'none', to: 'Bambu' },
      { label: 'Price', from: '₱800.00', to: '₱750.00' },
      { label: 'Net weight', from: '1,000 g', to: '500.5 g' },
    ]);
  });
  it('is empty when nothing changed, also when a detail was missing before', () => {
    expect(
      changesOf(spool, { ...spool, colorHex: null }, SPOOL_DETAILS, '₱')
    ).toEqual([]);
  });
  it('counts a supply in its own unit', () => {
    const tape = {
      name: 'Tape',
      group: null,
      unit: 'meter',
      packPrice: 100,
      packSize: 1_000,
      lowLevel: null,
      buyingLink: 'https://example.com/a',
    };
    const after = {
      ...tape,
      packSize: 550,
      lowLevel: 0,
      buyingLink: 'https://example.com/b',
    };
    expect(changesOf(tape, after, SUPPLY_DETAILS, '₱')).toEqual([
      { label: 'Pack size', from: '10 m', to: '5.5 m' },
      { label: 'Low level', from: 'none', to: '0 m' },
      { label: 'Buying link', from: null, to: null },
    ]);
  });
  it('names a new customer and new notes without showing them (FR-010)', () => {
    const quote = {
      title: 'Stamp',
      customerId: 1,
      notes: 'Old secret',
      quantity: 1,
      printMinutes: 60,
      filaments: [{ spoolLabel: 'PLA, Green', gramsPerPiece: 1_000 }],
      supplies: [],
      finalPrice: 100,
      currencySymbol: '₱',
    };
    const after = {
      ...quote,
      customerId: 2,
      notes: 'New secret',
      printMinutes: 90,
      supplies: [{ name: 'Ring', unit: 'piece', amountPerPiece: 200 }],
    };
    expect(changesOf(quote, after, QUOTE_DETAILS, '₱')).toEqual([
      { label: 'Customer', from: null, to: null },
      { label: 'Print time', from: '1 h', to: '1 h 30 min' },
      { label: 'Supplies per piece', from: 'none', to: 'Ring 2 pcs' },
      { label: 'Notes', from: null, to: null },
    ]);
  });
  it('shows rates the way the settings page does', () => {
    const before = { failureBp: 1_000, printerWatts: 130, currencySymbol: '₱' };
    const after = { failureBp: 1_250, printerWatts: 95, currencySymbol: '$' };
    expect(changesOf(before, after, SETTING_DETAILS, '₱', '$')).toEqual([
      { label: 'Currency symbol', from: '₱', to: '$' },
      { label: 'Printer power', from: '0.13 kW', to: '0.095 kW' },
      { label: 'Failure allowance', from: '10%', to: '12.5%' },
    ]);
  });
});

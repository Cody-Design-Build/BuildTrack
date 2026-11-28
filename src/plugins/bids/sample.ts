// Sample bid packages: two awarded on 2243 Lincoln (their bills are the sample bills 12-1 and
// 12-2), and on 87th St. ADU one with bids back to compare, one out for bid and one draft.
// Packages for jobs that aren't there, and bids from vendors that aren't, are skipped.
import type { Db } from '../../data';
import type { Bid, BidItem, BidPackage, BidPackageStatus, BidStatus } from './types';

type SampleBid = { vendorId: string; status: BidStatus; invited: string; received?: string; amount?: number; prices?: number[]; inc?: string; exc?: string; notes?: string; valid?: string; awarded?: string };

export function sampleBids(db: Pick<Db, 'jobs' | 'accounts'>): Pick<Db, 'bidPackages' | 'bids'> {
  const has = (id: string) => db.accounts.some((a) => a.id === id);
  const bidPackages: BidPackage[] = [];
  const bids: Bid[] = [];
  const pkg = (jobId: string, n: number, costCodeId: string, title: string, status: BidPackageStatus, created: string, due: string, scope: string, items: [string, number, string][], list: SampleBid[]) => {
    if (!db.jobs.some((j) => j.id === jobId)) return;
    const id = `bp-${jobId}-${n}`;
    const bidItems: BidItem[] = items.map(([description, quantity, unit], i) => ({ id: `${id}-i${i + 1}`, description, quantity, unit }));
    bidPackages.push({
      id, jobId, number: `${jobId.replace(/\D/g, '')}-${n}`, title, costCodeId, status, due, scope, items: bidItems, attachments: [],
      created: `${created}T09:00:00`, updated: `${created}T09:00:00`,
      statusDates: status === 'Draft' ? undefined : { 'Out for bid': `${created}T10:00:00`, ...(status === 'Awarded' ? { Awarded: `${list.find((b) => b.awarded)?.awarded}T11:00:00` } : {}) },
    });
    list.filter((b) => has(b.vendorId)).forEach((b, i) => {
      bids.push({
        id: `${id}-b${i + 1}`, packageId: id, jobId, vendorId: b.vendorId, status: b.status, invited: b.invited, received: b.received ?? '', amount: b.amount ?? 0,
        itemPrices: Object.fromEntries((b.prices ?? []).map((p, k) => [bidItems[k]?.id, p]).filter(([k]) => k)),
        inclusions: b.inc ?? '', exclusions: b.exc ?? '', notes: b.notes ?? '', validUntil: b.valid ?? '', attachments: [], awarded: b.awarded,
      });
    });
  };

  pkg('j12', 1, 'cc-electrical', 'Electrical — rough and finish', 'Awarded', '2026-10-14', '2026-10-28',
    'Complete electrical for the kitchen, primary suite and hall per the plans: new circuits, rough-in, devices, fixture install and final inspection. Panel is existing; confirm capacity.',
    [['Rough-in wiring, kitchen and primary suite', 1, 'lump'], ['Devices and fixture trim-out', 1, 'lump'], ['Permit and inspections', 1, 'lump']],
    [
      { vendorId: 'v4', status: 'Awarded', invited: '2026-10-14', received: '2026-10-24', amount: 33900, prices: [23150, 8950, 1800], inc: 'Permit, all wire and boxes, install of owner-supplied fixtures.', exc: 'Fixtures, patch and paint.', valid: '2026-12-31', awarded: '2026-10-29' },
      { vendorId: 'v6', status: 'Not selected', invited: '2026-10-14', received: '2026-10-27', amount: 36950, prices: [25350, 9500, 2100], inc: 'Permit and inspections.', exc: 'Fixtures, trenching, low-voltage.' },
    ]);
  pkg('j12', 2, 'cc-plumbing', 'Plumbing — rough and finish', 'Awarded', '2026-10-14', '2026-10-30',
    'Rough and finish plumbing for the kitchen and two baths, including relocating the gas line for the new range. Fixtures supplied by owner.',
    [['Rough plumbing, kitchen and two baths', 1, 'lump'], ['Gas line relocation', 1, 'lump'], ['Fixture set and trim-out', 1, 'lump']],
    [
      { vendorId: 'v5', status: 'Awarded', invited: '2026-10-14', received: '2026-10-29', amount: 58250, prices: [40550, 4700, 13000], inc: 'Permit, PEX supply, ABS drains, gas line.', exc: 'Fixtures and water heater.', awarded: '2026-11-02' },
      { vendorId: 'v7', status: 'Not selected', invited: '2026-10-14', received: '2026-10-30', amount: 62250, inc: 'Permit and testing.', exc: 'Gas line.' },
    ]);
  pkg('j7', 1, 'cc-electrical', 'ADU electrical', 'Out for bid', '2026-11-12', '2026-11-26',
    'Full electrical for the new 640 sq ft ADU: 100A subpanel fed from the main house, all rough wiring, devices, lighting install, EV-ready circuit and final inspection.',
    [['100A subpanel and feeder from main panel', 1, 'lump'], ['Rough wiring', 640, 'sqft'], ['Devices and light fixture install', 1, 'lump'], ['EV-ready 240V circuit', 1, 'ea']],
    [
      { vendorId: 'v4', status: 'Received', invited: '2026-11-12', received: '2026-11-21', amount: 20000, prices: [5050, 9900, 3750, 1300], inc: 'Permit, trenching for feeder up to 60 ft.', exc: 'Fixtures, EV charger unit.', valid: '2027-01-15' },
      { vendorId: 'v6', status: 'Received', invited: '2026-11-12', received: '2026-11-25', amount: 22400, prices: [5450, 10900, 4500, 1550], inc: 'Permit, trenching, Title 24 lighting controls.', exc: 'Fixtures.', notes: 'Can start the week of Jan 11.', valid: '2026-12-31' },
    ]);
  pkg('j7', 2, 'cc-plumbing', 'ADU plumbing', 'Out for bid', '2026-11-20', '2026-12-09',
    'Water, waste and vent for the ADU kitchenette and bath; tie-in to the existing sewer lateral; tankless water heater install.',
    [['Underground and rough plumbing', 1, 'lump'], ['Sewer tie-in', 1, 'lump'], ['Tankless water heater install', 1, 'ea'], ['Fixture set and trim-out', 1, 'lump']],
    [
      { vendorId: 'v5', status: 'Invited', invited: '2026-11-20' },
      { vendorId: 'v7', status: 'Declined', invited: '2026-11-20', notes: 'Booked through February.' },
    ]);
  pkg('j7', 3, 'cc-drywall', 'ADU drywall', 'Draft', '2026-11-26', '2026-12-16',
    'Hang, tape and finish the ADU to level 4, with moisture-resistant board in the bath. Approx. 2,400 sq ft of board.',
    [['Hang, tape and finish, level 4', 2400, 'sqft'], ['Moisture-resistant board, bath', 1, 'lump']],
    [
      { vendorId: 'v3', status: 'Invited', invited: '' },
      { vendorId: 'v8', status: 'Invited', invited: '' },
    ]);
  return { bidPackages, bids };
}

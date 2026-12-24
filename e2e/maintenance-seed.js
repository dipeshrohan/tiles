// The die-casting sample plant's past maintenance jobs in the fake API, read as Import data reads them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCsv } from '../js/lib/csv.ts';
import { maintenanceJobs, suggestJobs } from '../js/lib/maintenance.ts';

const FILE = join(import.meta.dirname, '../data/sample-plants/die-casting/cmms/work-orders.csv');

export function seedJobs(fake) {
  const [header, ...rows] = parseCsv(readFileSync(FILE, 'utf8'));
  const mapping = suggestJobs(header, rows, 'Europe/Berlin');
  for (const j of maintenanceJobs(rows, mapping))
    fake.maintenance.set(j.work_order, { ...j, currency: mapping.currency });
}

import type { Db } from '../../data';
import { customerOf, partyFields } from './merge';

// Leave space for the extension and keep the identifying number even on long jobs.
function segment(value: string, limit: number) {
  const clean = value.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim();
  const encoder = new TextEncoder();
  let result = '';
  for (const char of clean) {
    if (encoder.encode(result + char).length > limit) break;
    result += char;
  }
  return result.trim();
}

export function documentTitle(db: Db, jobId: string, type: string, number: string) {
  const job = db.jobs.find((j) => j.id === jobId);
  const customer = partyFields(db, customerOf(db, jobId)).name;
  return [segment(job?.name ?? '', 72), segment(customer, 52), segment(type, 36), segment(number, 30)].filter(Boolean).join(' - ');
}

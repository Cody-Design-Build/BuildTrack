import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Budget } from '../../core/money-in/types';
import { localIso } from '../../model';
import { exchangeSignature } from './signatures';

// A single pass. Only the configured company's pending envelopes are eligible.
export async function syncSignatures(sb: SupabaseClient, company: string) {
  if (!company || company !== process.env.SIGN_COMPANY_ID) throw Error('Invalid signing company');
  let checked = 0, imported = 0, failed = 0, cursor = '';
  for (;;) {
    const { data, error } = await sb.from('records').select('id,data,updated_at')
      .eq('company_id', company).eq('collection', 'budgets').eq('data->>status', 'Sent')
      .is('data->signedCopy', null).in('data->signatureRequest->>state', ['draft', 'sent'])
      .gt('id', cursor).order('id').limit(50);
    if (error || !data) throw Error('Could not read pending signatures');
    if (!data.length) break;
    for (const row of data) {
      cursor = row.id;
      const budget: Budget = row.data;
      if (budget.id !== row.id || !budget.signatureRequest || budget.signedCopy) continue;
      checked++;
      try {
        const response = await exchangeSignature(company, budget, 'refresh', async bytes => {
          const fileId = 'pdf-' + createHash('sha256').update(bytes).digest('hex');
          const result = await sb.storage.from('files').upload(company + '/' + fileId, bytes,
            { contentType: 'application/pdf', upsert: true });
          if (result.error) throw Error('Upload failed');
          return { fileId };
        });
        if (!response.ok) throw Error('Refresh failed');
        const { request, file } = await response.json();
        if (request.state === budget.signatureRequest.state) continue;
        if (request.state === 'completed' && (!file || !request.certificate)) throw Error('Incomplete documents');
        // A manual refresh, edit or approval during download wins.
        const saved = await sb.from('records').update({
          data: { ...budget, signatureRequest: request, signedCopy: file, updated: localIso() },
          origin: 'signature-sync',
        }).eq('company_id', company).eq('collection', 'budgets').eq('id', row.id)
          .eq('updated_at', row.updated_at).select('id');
        if (saved.error) throw Error('Write failed');
        if (saved.data.length && file) imported++;
      } catch { failed++; }
    }
  }
  return { checked, imported, failed };
}

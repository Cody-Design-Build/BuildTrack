import type { Command, CrewState, Entry } from './types';

export const previewKey = 'bt-crew-preview-v1';
export function emptyCrew(): CrewState {
  return {
    role: 'owner',
    revision: 0,
    shop: true,
    jobIds: [],
    grants: [],
    links: {},
    rates: [],
    entries: [],
    mappings: {},
    snapshots: {},
    batches: [],
    payments: [],
  };
}

export function applySample(previous: CrewState, c: Command): CrewState {
  if (c.type === 'read') return previous;
  const state = structuredClone(previous);
  const updated = new Date().toISOString();
  const actor = 'Local preview';
  const locked = (id: string) => state.batches.some((b) => !b.void && b.allocations.some((a) => a.entryId === id));
  const rateFor = (e: Entry) =>
    state.rates.filter((r) => r.personId === e.personId && r.day <= e.day).sort((a, b) => b.day.localeCompare(a.day))[0]
      ?.cents ?? 0;
  function invalidateChangedRates() {
    for (const e of state.entries)
      if (e.status === 'approved' && !locked(e.id) && rateFor(e) !== state.snapshots[e.id]) {
        e.status = 'submitted';
        delete state.snapshots[e.id];
      }
  }
  state.revision++;
  switch (c.type) {
    case 'grant':
      state.grants = state.grants.filter((g) => g.userId !== c.grant.userId);
      if (c.grant.role !== 'none') state.grants.push(c.grant);
      break;
    case 'link':
      if (c.teamId && Object.entries(state.links).some(([p, t]) => p !== c.personId && t === c.teamId))
        throw Error('Team member already linked');
      state.links[c.personId] = c.teamId;
      break;
    case 'map':
      if (c.employeeId && Object.entries(state.mappings).some(([p, t]) => p !== c.personId && t === c.employeeId))
        throw Error('Gusto employee already linked');
      state.mappings[c.personId] = c.employeeId;
      break;
    case 'rate':
      state.rates = state.rates.filter((r) => r.day !== c.rate.day || r.personId !== c.rate.personId).concat(c.rate);
      invalidateChangedRates();
      break;
    case 'save': {
      const old = state.entries.find((e) => e.id === c.replaceId);
      if (c.replaceId && (!old || old.status !== (c.planned ? 'planned' : 'draft'))) throw Error('This row is locked');
      if (old) old.status = 'cancelled';
      const series = old?.series ?? crypto.randomUUID();
      for (const row of c.rows) {
        const active = state.entries.filter(
          (e) => e.status !== 'cancelled' && e.status !== 'absent' && e.status !== 'planned',
        );
        if (
          row.assignmentId &&
          old?.assignmentId !== row.assignmentId &&
          previous.entries.some((e) => e.status !== 'cancelled' && e.assignmentId === row.assignmentId)
        )
          throw Error('Assignment already confirmed');
        const same = active.filter((e) => e.personId === row.personId && e.day === row.day);
        if (!c.planned && same.reduce((n, e) => n + e.minutes, row.minutes) > 1440)
          throw Error('More than 24 hours in one day');
        if (
          !c.planned &&
          row.start != null &&
          same.some(
            (e) =>
              e.start != null &&
              e.start < row.start! + row.minutes + (row.breakMinutes ?? 0) &&
              row.start! < e.start + e.minutes + (e.breakMinutes ?? 0),
          )
        )
          throw Error('Hours overlap');
        state.entries.push({
          ...row,
          series,
          source: c.source,
          updated,
          actor,
          id: crypto.randomUUID(),
          status: c.planned ? 'planned' : 'draft',
        });
      }
      break;
    }
    case 'transition':
      for (const id of c.ids) {
        const e = state.entries.find((r) => r.id === id);
        if (!e || locked(id)) throw Error('This row is locked');
        const allowed = {
          cancelled: ['draft', 'planned'],
          submitted: ['draft'],
          approved: ['submitted'],
          draft: ['submitted', 'approved'],
          absent: ['planned'],
        };
        if (!allowed[c.status].includes(e.status)) throw Error('Refresh to see current hours');
        Object.assign(e, { status: c.status, actor, updated, reason: c.reason });
        if (c.status === 'approved') state.snapshots[id] = rateFor(e);
        else delete state.snapshots[id];
      }
      break;
    case 'batch':
      if (c.batch.allocations.some((a) => locked(a.entryId) || !state.snapshots[a.entryId]))
        throw Error('Check approved hours and rates');
      state.batches.push(c.batch);
      break;
    case 'void': {
      const b = state.batches.find((b) => b.id === c.batchId);
      if (!b || state.payments.some((p) => p.batchId === b.id)) throw Error('Cannot void this worksheet');
      b.void = true;
      invalidateChangedRates();
      break;
    }
    case 'payment':
      if (state.payments.some((p) => p.id === c.payment.id)) return previous;
      state.payments.push(c.payment);
      break;
  }
  const prior = new Map(previous.entries.map((e) => [e.id, e]));
  for (const e of state.entries) {
    e.locked = locked(e.id);
    if (prior.get(e.id)?.status !== e.status) {
      e.actor = actor;
      e.updated = updated;
      e.history = [...(e.history ?? []), { actor, updated, status: e.status, reason: e.reason }];
    }
  }
  return state;
}

import assert from 'node:assert/strict';
import { emptyCrew, applySample } from '../src/plugins/crew/sample';
const shift = { personId: 'p1', jobId: 'j1', day: '2026-01-02', minutes: 300, site: 'Oak' };
const initial = emptyCrew();
const planned = applySample(initial, { type: 'save', planned: true, source: 'Office', rows: [shift] });
assert.equal(planned.entries[0].status, 'planned');
const command = {
  type: 'save',
  planned: false,
  source: 'Report',
  rows: [
    { ...shift, assignmentId: planned.entries[0].id },
    { ...shift, minutes: 180, jobId: 'j2', site: 'Pine' },
  ],
} as const;
const saved = applySample(planned, { ...command, rows: [...command.rows] });
assert.equal(
  saved.entries.filter((x) => x.status === 'draft').reduce((sum, x) => sum + x.minutes, 0),
  480,
);
assert.throws(() => applySample(saved, { ...command, rows: [...command.rows] }), /confirmed/);
assert.equal(planned.entries.length, 1);
const paid = applySample(saved, { type: 'rate', rate: { personId: 'p1', day: '2026-01-01', cents: 3000 } });
const ids = saved.entries.slice(1).map((e) => e.id);
const reviewed = applySample(applySample(paid, { type: 'transition', ids, status: 'submitted' }), {
  type: 'transition',
  ids,
  status: 'approved',
});
assert.equal(reviewed.snapshots[ids[0]], 3000);
assert.throws(
  () => applySample(reviewed, { type: 'save', planned: false, source: 'Edit', replaceId: ids[1], rows: [shift] }),
  /locked/,
);
assert.equal(initial.entries.length, 0);
console.log('Crew sample lifecycle passed');
const batch = {
  id: 'b',
  start: shift.day,
  end: shift.day,
  payday: shift.day,
  schedule: 'Weekly',
  allocations: [
    { ...shift, worker: 'Avery', entryId: ids[0], employeeId: 'g1', category: 'regular' as const, cents: 3000 },
  ],
};
const frozen = applySample(reviewed, { type: 'batch', batch });
const raised = applySample(frozen, { type: 'rate', rate: { personId: 'p1', day: shift.day, cents: 3200 } });
assert.equal(raised.snapshots[ids[0]], 3000);
const voided = applySample(raised, { type: 'void', batchId: 'b' });
assert.equal(voided.entries.find((e) => e.id === ids[0])?.status, 'submitted');
assert.equal(voided.snapshots[ids[0]], undefined);

import { buildPerson, buildTeamMember, putPerson, putTeamMember } from '../src/contacts';
import { seed } from '../src/seed';
{
  const member = buildTeamMember({name:'Alex',email:'Alex@example.com'});
  const person = buildPerson({firstName:'Alex',lastName:'Case',email:'alex@example.com',isEmployee:true,phone:'555',employeeTitle:'Lead',teamMemberId:member.id});
  const db = {...seed(), team:[member],people:[]};
  const saved = putPerson(db,person);
  assert.equal(saved.team[0].title,'Lead');
  assert.equal(saved.team[0].name,'Alex Case');
  assert.equal(saved.team[0].email,member.email);
  const edited = putTeamMember(saved,{...saved.team[0],title:'Foreman',phone:'123'});
  assert.equal(edited.people[0].employeeTitle,'Foreman');
  assert.equal(edited.people[0].phone,'123');
  assert.throws(()=>putPerson(saved,{...person,id:'another'}));
  assert.throws(()=>putPerson(saved,{...person,email:'different@example.com'}));
  assert.equal(putPerson(saved,{...person,isEmployee:false}).people[0].teamMemberId,undefined);
  assert.equal(putPerson(db,{...person,teamMemberId:undefined}).team[0].title,undefined);
}

import { submitReport } from '../src/plugins/crew/report';
{
  const existing = applySample(initial,{type:'save',planned:false,rows:[shift],source:'Earlier'});
  let current=existing;
  const result=await submitReport(existing,[{...shift,minutes:120,site:'Another'}],'Today',async (command,revision)=>{
    assert.equal(revision,current.revision);
    return current=applySample(current,command);
  });
  assert.deepEqual(result.entries.map(e=>e.status),['draft','submitted']);
  await assert.rejects(submitReport(existing,[shift],'',async()=>existing),/duplicate/i);
  await assert.rejects(submitReport(initial,[shift],'',async c=>{
    if(c.type==='transition')throw Error('changed');
    return applySample(initial,c);
  }),/Timesheets/);
}

import { useState } from 'react';
import { buildTeamMember, putTeamMember, whyNotTeamMember } from '../contacts';
import type { TeamMember } from '../data';
import { useStore } from '../store';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Field } from '../components/Page';

export interface TeamMemberSheetProps {
  member?: TeamMember;
  onClose: () => void;
}

export function TeamMemberSheet({ member, onClose }: TeamMemberSheetProps) {
  const { db, update } = useStore();
  const linked = member && db.people.some(p => p.teamMemberId === member.id);
  const [name, setName] = useState(member?.name ?? '');
  const [email, setEmail] = useState(member?.email ?? '');
  const [title, setTitle] = useState(member?.title ?? '');
  const [phone, setPhone] = useState(member?.phone ?? '');

  const why = whyNotTeamMember(db, { name, email }, member?.id);
  const canSave = !why;

  const handleSave = () => {
    if (!canSave) return;
    const next = buildTeamMember({ name, email, title, phone }, member);
    update((d) => putTeamMember(d, next));
    onClose();
  };

  const handleDelete =
    member && !linked && db.team.length > 1
      ? () => {
          if (!confirm(`Remove ${member.name} from the team?`)) return;
          update((d) => ({
            ...d,
            team: d.team.filter((t) => t.id !== member.id),
          }));
          onClose();
        }
      : undefined;

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="shrink-0 border-b border-border bg-card px-5 py-4 pr-12">
          <SheetTitle>{member ? 'Edit teammate' : 'Add teammate'}</SheetTitle>
          <SheetDescription>
            {linked ? 'Changes also update the employee contact. Disconnect in Contacts before changing email or removing this teammate.' : 'Internal staff profile used across tasks, schedules, and email.'}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <Field label="Name">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Sam Rivera"
              autoFocus
            />
          </Field>

          <Field label="Email">
            <input
              disabled={linked}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
            />
          </Field>

          <Field label="Role / Title">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Project Manager, Estimator, Superintendent"
            />
          </Field>

          <Field label="Phone">
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="(415) 555-0100"
            />
          </Field>

          {(name.trim() || email.trim()) && why && <p className="form-warn">{why}</p>}

          <p className="form-note text-muted-foreground">
            Adding their work email lets BuildTrack recognize them as Team in Email and automatically
            bind their login when they sign in.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-5 py-3">
          {handleDelete && (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={handleDelete}
            >
              Remove
            </Button>
          )}
          <span className="flex-1" />
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={handleSave} disabled={!canSave}>
            Save
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

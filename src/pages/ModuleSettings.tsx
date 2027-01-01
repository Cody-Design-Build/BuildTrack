import { useSurfaceAccess } from '../useSurfaceAccess';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useIsAdmin } from '../lib/useIsAdmin';
import { constructionERP, inConstructionERP } from '../plugins/modules';
import { activeOf } from '../plugins/activation';
import { blockedBy, installedPlugins, isSwitchedOn, roleChoice, usePlugins, withPluginOn, withRoleChoice } from '../plugins/registry';
import type { PluginChoices } from '../data';
import { useStore } from '../store';
import { SettingsCard } from './SettingsCard';

export function ModuleSettings() {
  const surfaces = useSurfaceAccess();
  const admin = useIsAdmin();
  const { update } = useStore();
  const active = usePlugins();
  const installed = installedPlugins();
  const features = Object.values(constructionERP.features).flat();
  const optional = installed.filter(p => !p.core).sort((a, b) => a.name.localeCompare(b.name));

  const trigger = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<{
    action: string;
    stopped: string[];
    choices: () => PluginChoices;
  } | null>(null);

  function review(action: string, choices: () => PluginChoices, turningOff?: string) {
    if (!admin) return;
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const after = new Set(activeOf(installed, choices()).map(p => p.id));
    const stopped = active.filter(p => p.id !== turningOff && !after.has(p.id)).map(p => p.name);
    setPending({ action, stopped, choices });
  }

  function confirmChange() {
    if (!pending || !admin) return;
    const plugins = pending.choices();
    update(db => ({ ...db, plugins }));
    setPending(null);
  }

  return (
    <>
      <SettingsCard title={constructionERP.name} action={<span className="text-xs font-medium text-muted-foreground">Required</span>}
        note="Jobs, contracts, billing and job costs work together. Use Navigation to choose what appears in your sidebar.">
        <details>
          <summary className="cursor-pointer text-sm font-medium">View {features.length} included features</summary>
          <ul className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
            {features.map(name => <li key={name}>{name}</li>)}
          </ul>
        </details>
      </SettingsCard>
      {surfaces.eligible && <SettingsCard title="Personal sidebars" action={
        <Switch aria-label="Personal sidebars" checked={surfaces.enabled} onCheckedChange={surfaces.toggle} />
      }>
        <p className="text-sm text-muted-foreground">Private preview on this browser. Create personal surfaces in Switch apps or Agent. Turning this off keeps your saved pages.</p>
        {surfaces.error && <p role="alert">Could not save this preference. Check browser storage.</p>}
      </SettingsCard>}
      <SettingsCard title="Optional modules" note={admin
        ? 'Changes apply to the whole company. To customize only your sidebar, use Navigation.'
        : 'Only owners and admins can change which features are available to the company.'}>
        <ul className="divide-y">
          {optional.map(p => {
            const needs = blockedBy(p);
            const role = p.role;
            const selected = !role || roleChoice(role.id)?.id === p.id;
            const enabled = isSwitchedOn(p.id);
            return (
              <li key={p.id} className="flex items-center justify-between gap-4 py-4 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{p.name}</div>
                  <p className="text-sm text-muted-foreground">{p.description}</p>
                  {needs.length > 0 && <p className="mt-1 text-sm font-medium">
                    {enabled && selected ? 'Paused until you enable ' : 'Requires '}{needs.join(', ')}
                  </p>}
                </div>
                {role && !selected
                  ? <button className="shrink-0 text-sm underline" disabled={!admin || !!needs.length}
                      onClick={() => review('Use ' + p.name, () => withRoleChoice(role.id, p.id))}>Select</button>
                  : <Switch aria-label={p.name} checked={enabled} disabled={!admin || (!enabled && !!needs.length)}
                      onCheckedChange={on => review((on ? 'Turn on ' : 'Turn off ') + p.name, () => withPluginOn(p.id, on), on ? undefined : p.id)} />}
              </li>
            );
          })}
        </ul>
      </SettingsCard>
      <SettingsCard title="Platform" note="These shared features are always on.">
        <ul className="flex flex-wrap gap-2">
          {installed.filter(p => p.core && p.id !== 'buildtrack.surface' && !inConstructionERP(p.id)).map(p =>
            <li key={p.id} className="rounded-md bg-muted px-2 py-1 text-sm">{p.name}</li>)}
        </ul>
      </SettingsCard>
      <Dialog open={!!pending} onOpenChange={open => { if (!open) setPending(null); }}>
        <DialogContent className="sm:max-w-md" onCloseAutoFocus={event => {
          event.preventDefault();
          trigger.current?.focus();
        }}>
          <DialogHeader className="text-left">
            <DialogTitle className="pr-6">{pending?.action} for everyone?</DialogTitle>
            <DialogDescription>
              This changes which features your team can use. Existing records will be kept.
              {!!pending?.stopped.length && ' These features will become unavailable: ' + pending.stopped.join(', ') + '.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button disabled={!admin} onClick={confirmChange}>{pending?.action}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

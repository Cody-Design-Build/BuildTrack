import { Switch } from '@/components/ui/switch';
import { useIsAdmin } from '../lib/useIsAdmin';
import { constructionERP, inConstructionERP } from '../plugins/modules';
import { activeOf } from '../plugins/activation';
import { blockedBy, installedPlugins, isSwitchedOn, roleChoice, usePlugins, withPluginOn, withRoleChoice } from '../plugins/registry';
import type { PluginChoices } from '../data';
import { useStore } from '../store';
import { SettingsCard } from './SettingsCard';

export function ModuleSettings() {
  const admin = useIsAdmin();
  const { update } = useStore();
  const active = usePlugins();
  const installed = installedPlugins();
  const features = Object.values(constructionERP.features).flat();
  const optional = installed.filter(p => !p.core).sort((a, b) => a.name.localeCompare(b.name));

  function apply(next: PluginChoices, question: string) {
    const after = new Set(activeOf(installed, next).map(p => p.id));
    const stopped = active.filter(p => !after.has(p.id)).map(p => p.name);
    const impact = stopped.length ? '\n\nWill become unavailable: ' + stopped.join(', ') + '.' : '';
    if (admin && window.confirm(question + ' for everyone?' + impact + '\n\nExisting records will be kept.')) {
      update(db => ({ ...db, plugins: next }));
    }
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
      <SettingsCard title="Optional modules" note={admin
        ? 'Changes apply to the whole company. To customize only your sidebar, use Navigation.'
        : 'Only owners and admins can change which features are available to the company.'}>
        <ul className="divide-y">
          {optional.map(p => {
            const needs = blockedBy(p);
            const selected = !p.role || roleChoice(p.role.id)?.id === p.id;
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
                {p.role && !selected
                  ? <button className="shrink-0 text-sm underline" disabled={!admin || !!needs.length}
                      onClick={() => p.role && apply(withRoleChoice(p.role.id, p.id), 'Use ' + p.name)}>Select</button>
                  : <Switch aria-label={p.name} checked={enabled} disabled={!admin || (!enabled && !!needs.length)}
                      onCheckedChange={on => apply(withPluginOn(p.id, on), 'Turn ' + (on ? 'on ' : 'off ') + p.name)} />}
              </li>
            );
          })}
        </ul>
      </SettingsCard>
      <SettingsCard title="Platform" note="These shared features are always on.">
        <ul className="flex flex-wrap gap-2">
          {installed.filter(p => p.core && !inConstructionERP(p.id)).map(p =>
            <li key={p.id} className="rounded-md bg-muted px-2 py-1 text-sm">{p.name}</li>)}
        </ul>
      </SettingsCard>
    </>
  );
}

import { jobWorkflow } from '../jobWorkflow';
import { hostedAgent } from '../nativeWorkspace';
import { SettingsCard } from './SettingsCard';

export function WorkflowSettings() {
  return (
    <SettingsCard title="Workflows" note={hostedAgent
      ? 'Open Workflows in Agent chat to add these instructions to an editable new conversation. Review the draft before sending.'
      : 'Starting a workflow requires a hosted Agent workspace.'}>
      <details className="border-t py-3">
        <summary className="cursor-pointer font-medium">{jobWorkflow.title}</summary>
        <p className="my-2 text-sm text-muted-foreground">{jobWorkflow.description}</p>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          {jobWorkflow.steps.map(step => <li key={step}>{step}</li>)}
        </ol>
      </details>
      <p className="text-sm text-muted-foreground">More workflows are coming.</p>
    </SettingsCard>
  );
}

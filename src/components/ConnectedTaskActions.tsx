import { usePlugins } from '../plugins/registry';
import type { TaskActionProps } from '../plugins/sdk';

export function ConnectedTaskActions(props: TaskActionProps) {
  const Actions = usePlugins().find((plugin) => plugin.taskActions)?.taskActions;
  return Actions ? <Actions {...props} /> : null;
}

export function ConnectedTaskCreate(props: { jobId?: string }) {
  const Create = usePlugins().find((plugin) => plugin.taskCreate)?.taskCreate;
  return Create ? <Create {...props} /> : null;
}

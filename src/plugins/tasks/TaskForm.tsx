// The form for adding or changing a task, opened from Projects/Tasks and from the buttons Tasks
// puts on other pages (Slots.tsx). Includes a Desktop-only Mail drawer trigger when editing a task.
import { useState } from 'react';
import { Mail } from 'lucide-react';
import { useIsDesktop } from '../../useDesktop';
import { Button } from '@/components/ui/button';
import { MailDrawer } from './MailDrawer';
import { TaskFormCore, type TaskFormCoreProps } from './TaskFormCore';

export type TaskFormProps = Omit<TaskFormCoreProps, 'extraAction'>;

export function TaskForm(props: TaskFormProps) {
  const [mailOpen, setMailOpen] = useState(false);
  const desktopApp = useIsDesktop();
  const showMail = Boolean(props.task && desktopApp);

  return (
    <>
      <TaskFormCore
        {...props}
        extraAction={
          showMail ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => setMailOpen(true)}
            >
              <Mail className="size-3.5" />
              Mail
            </Button>
          ) : undefined
        }
      />
      {showMail && props.task && (
        <MailDrawer
          open={mailOpen}
          onOpenChange={setMailOpen}
          collection="tasks"
          recordId={props.task.id}
          title={props.task.name}
        />
      )}
    </>
  );
}

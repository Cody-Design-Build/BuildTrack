import { createContext, useContext, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import type { SkillOption } from './AgentWorkflows';
import { PageChat } from './PageEvidence';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';

type Target = { id: string; name: string };
export const AskAboutTask = createContext<((task: Target) => void) | undefined>(undefined);

type Props = {
  children: ReactNode;
  ready: boolean;
  blocked: boolean;
  skills?: SkillOption[];
  activeSkill: string;
  draft: (text: string, skill: string) => void;
};

export function TaskAgentDraft({ children, ready, blocked, skills, activeSkill, draft }: Props) {
  const [task, setTask] = useState<Target>();
  const [skill, setSkill] = useState('');
  const chat = useContext(PageChat);
  const full = useLocation().pathname === '/agent';
  const workflows = skills?.filter((item) => item.workflow) ?? [];
  const current = skills?.find((item) => item.id === activeSkill);
  const selected = workflows.find((item) => item.id === skill);
  function open(target: Target) {
    setSkill(current?.workflow ? current.id : '');
    setTask(target);
    if (!full) chat?.show();
  }
  return (
    <AskAboutTask.Provider value={open}>
      {children}
      {task && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) setTask(undefined);
          }}
        >
          <DialogContent>
            <DialogTitle>Ask Agent about this task</DialogTitle>
            <DialogDescription className="break-words">{task.name}</DialogDescription>
            {!ready ? (
              <p role="status">Connect Agent to continue.</p>
            ) : blocked ? (
              <p role="status">Finish your current message or open an empty session first.</p>
            ) : (
              <>
                {!!workflows.length && (
                  <label className="grid gap-1 text-sm">
                    Workflow
                    <select
                      className="min-w-0 rounded-md border bg-background p-2"
                      value={skill}
                      onChange={(e) => setSkill(e.target.value)}
                    >
                      <option value="">Ask without a workflow</option>
                      {workflows.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <p className="text-sm text-muted-foreground">Review the task reference in chat before sending.</p>
                <Button
                  disabled={!!skill && !selected}
                  onClick={() => {
                    const reference = '/tasks?id=' + encodeURIComponent(task.id);
                    draft(
                      selected
                        ? 'Start the selected workflow for task ' + reference + '. Ask for any missing details.'
                        : 'Review task ' + reference + ' and suggest the next step. Do not change any records.',
                      skill || (current && !current.workflow ? current.id : ''),
                    );
                    setTask(undefined);
                  }}
                >
                  Prepare message
                </Button>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </AskAboutTask.Provider>
  );
}

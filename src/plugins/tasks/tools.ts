// Agent tools for projects and tasks (server only, see src/agent/sdk.ts).
import { z } from 'zod';
import { checkParty, find, findJob, names, refuseIf, toolsFor, type PluginTools } from '../../agent/sdk';
import { aboutId, notesAbout } from '../../core/notes/notes';
import { buildProject, linkProjectParty, projectLinksFor, putProject, unlinkProjectParty, whyNotProject, whyNotProjectLink, type ProjectFields } from './projects';
import { buildTask, putTask, setTaskDone, whyNotTask } from './tasks';
import base from './base';
import { PROJECT_STATUSES, type Task, type TasksDb } from './types';

const defineTool = toolsFor<TasksDb>();

const PROJECT_STATUS = z.enum(PROJECT_STATUSES);
const WAITING_ON = z.object({
  side: z.enum(['us', 'party']).describe('"us" when our team holds the ball, "party" when waiting on a person or company'),
  partyId: z.string().optional().describe('Person or account id; required when side is "party", omit when side is "us"'),
  since: z.string().describe('yyyy-mm-dd when waiting started'),
  note: z.string().optional().describe('Short note on what is being waited on'),
});

export default {
  plugin: base.id,
  tools: [
    defineTool({
      name: 'project_overview',
      title: 'Project overview',
      description: 'Everything about one project: its status, owner, waiting-on state, linked job (if any), linked contacts with roles and emails, open and completed tasks, About summary (if present), and recent project notes count. Pair with brief ({ collection: "projects", id }) before updating a project or logging notes.',
      input: z.object({
        projectId: z.string().describe('Project id (list_records with collection "projects" lists them)'),
      }),
      run: (ctx, { projectId }) => {
        const project = find(ctx.db.projects, projectId, 'project', 'list_records with collection "projects" lists them.');
        const n = names(ctx.db);
        const job = project.jobId ? ctx.db.jobs.find((j) => j.id === project.jobId) : undefined;
        const owner = project.ownerId ? ctx.db.team.find((m) => m.id === project.ownerId) : undefined;
        const links = projectLinksFor(ctx.db, project.id).map((l) => {
          const person = ctx.db.people.find((p) => p.id === l.partyId);
          const account = person ? undefined : ctx.db.accounts.find((a) => a.id === l.partyId);
          return {
            id: l.id,
            partyId: l.partyId,
            kind: person ? ('person' as const) : account ? ('account' as const) : ('unknown' as const),
            name: n.party(l.partyId),
            email: person?.email ?? account?.email ?? '',
            phone: person?.phone ?? account?.phone ?? '',
            role: l.role,
          };
        });
        const shapeTask = (t: Task) => ({
          ...t,
          ...(t.partyId ? { party: n.party(t.partyId) } : {}),
          assigneeNames: t.assignees.map((id) => ctx.db.team.find((m) => m.id === id)?.name ?? id),
        });
        const projectTasks = ctx.db.tasks.filter((t) => t.projectId === project.id);
        const openTasks = projectTasks.filter((t) => !t.done).map(shapeTask);
        const completedTasks = projectTasks.filter((t) => t.done).map(shapeTask);
        const about = ctx.db.abouts.find((a) => a.id === aboutId({ collection: 'projects', id: project.id }));
        const projectNotes = notesAbout(ctx.db, { collection: 'projects', id: project.id });
        return {
          project: {
            ...project,
            ownerName: owner?.name ?? '',
            ...(project.waitingOn?.partyId ? { waitingOnPartyName: n.party(project.waitingOn.partyId) } : {}),
          },
          job: job ? { id: job.id, name: job.name, address: job.address, status: job.status } : null,
          links,
          openTasks,
          completedTasks,
          about: about
            ? {
                body: about.body,
                version: about.version,
                from: about.from,
                updated: about.updated,
                updatedBy: about.updatedBy,
                ...(about.byAgent ? { byAgent: true } : {}),
              }
            : null,
          notesCount: projectNotes.length,
          latestNoteDate: projectNotes[0]?.date ?? null,
        };
      },
    }),
    defineTool({
      name: 'create_project',
      title: 'Add a project',
      description: 'Adds a project, either linked to a job (jobId) or standalone (omit jobId, e.g. an internal audit), with optional status, owner (team member id), target date and waiting-on state.',
      input: z.object({
        name: z.string().min(1),
        jobId: z.string().optional().describe('Job id when this project belongs to a job; omit for a standalone project'),
        status: PROJECT_STATUS.optional().describe('Default Planned'),
        ownerId: z.string().optional().describe('Team member id from collection "team"'),
        targetDate: z.string().optional().describe('yyyy-mm-dd'),
        waitingOn: WAITING_ON.optional(),
      }),
      writes: true,
      skill: 'managing-projects',
      run: async (ctx, a) => {
        const project = buildProject({
          name: a.name,
          jobId: a.jobId,
          status: a.status,
          ownerId: a.ownerId,
          targetDate: a.targetDate,
          waitingOn: a.waitingOn,
        });
        refuseIf(whyNotProject(ctx.db, { ...project, ...(a.waitingOn ? { waitingOn: a.waitingOn } : {}) }));
        await ctx.save(putProject(ctx.db, project));
        return { ...project, job: names(ctx.db).job(project.jobId) };
      },
    }),
    defineTool({
      name: 'update_project',
      title: 'Change a project',
      description: 'Changes a project\'s name, linked job (cascading jobId to all tasks in the project; empty string "" makes it standalone), status, owner, target date, or waiting-on state (pass null to clear waitingOn).',
      input: z.object({
        projectId: z.string(),
        name: z.string().optional(),
        jobId: z.string().optional().describe('Job id, or empty string "" to make standalone'),
        status: PROJECT_STATUS.optional(),
        ownerId: z.string().optional().describe('Team member id, or empty string "" to clear'),
        targetDate: z.string().optional().describe('yyyy-mm-dd, or empty string "" to clear'),
        waitingOn: WAITING_ON.nullable().optional().describe('Waiting-on state, or null to clear'),
      }),
      writes: true,
      skill: 'managing-projects',
      run: async (ctx, { projectId, ...patch }) => {
        const existing = find(ctx.db.projects, projectId, 'project', 'list_records with collection "projects" lists them.');
        const fields: ProjectFields = {
          name: patch.name ?? existing.name,
          ...(patch.jobId !== undefined ? { jobId: patch.jobId } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
          ...(patch.targetDate !== undefined ? { targetDate: patch.targetDate } : {}),
          ...(patch.waitingOn !== undefined ? { waitingOn: patch.waitingOn ?? undefined } : {}),
        };
        const next = buildProject(fields, existing);
        refuseIf(whyNotProject(ctx.db, { ...next, ...(patch.waitingOn ? { waitingOn: patch.waitingOn } : {}) }));
        const cascadedTasks = existing.jobId !== next.jobId
          ? ctx.db.tasks.filter((t) => t.projectId === next.id && t.jobId !== next.jobId).length
          : 0;
        await ctx.save(putProject(ctx.db, next));
        return { ...next, job: names(ctx.db).job(next.jobId), ...(cascadedTasks ? { cascadedTasks } : {}) };
      },
    }),
    defineTool({
      name: 'link_to_project',
      title: 'Put someone on a project',
      description: 'Links a person or company (partyId) to a project with a role, e.g. Customer, Supplier, Subcontractor, Inspector. Duplicate (projectId, partyId, role) links are refused.',
      input: z.object({
        projectId: z.string(),
        partyId: z.string().describe('Person or account id'),
        role: z.string().min(1).describe('e.g. "Customer", "Supplier", "Subcontractor", "Inspector"'),
      }),
      writes: true,
      skill: 'managing-projects',
      run: async (ctx, { projectId, partyId, role }) => {
        refuseIf(whyNotProjectLink(ctx.db, projectId, partyId, role));
        const next = linkProjectParty(ctx.db, projectId, partyId, role);
        await ctx.save(next);
        const link = next.projectLinks[next.projectLinks.length - 1];
        const project = next.projects.find((p) => p.id === projectId);
        return { ...link, project: project?.name ?? '', who: names(ctx.db).party(partyId) };
      },
    }),
    defineTool({
      name: 'unlink_from_project',
      title: 'Remove someone from a project',
      description: 'Removes a contact link from a project by linkId (project_overview lists link ids).',
      input: z.object({
        linkId: z.string().describe('Project link id'),
      }),
      writes: true,
      skill: 'managing-projects',
      run: async (ctx, { linkId }) => {
        const link = find(ctx.db.projectLinks, linkId, 'project link', 'project_overview or list_records with collection "projectLinks" lists them.');
        await ctx.save(unlinkProjectParty(ctx.db, linkId));
        const project = ctx.db.projects.find((p) => p.id === link.projectId);
        return {
          removed: link.id,
          projectId: link.projectId,
          project: project?.name ?? '',
          partyId: link.partyId,
          who: names(ctx.db).party(link.partyId),
          role: link.role,
        };
      },
    }),
    defineTool({
      name: 'create_task',
      title: 'Add a task',
      description: 'Adds a to-do for the team, optionally in a project (inheriting the project\'s jobId), on a job, about a person or account, with a due date, a type, waitingOnParty flag and assignees (team member ids from collection "team").',
      input: z.object({
        name: z.string().min(1),
        projectId: z.string().optional().describe('Project id; when set, jobId is inherited from the project'),
        jobId: z.string().optional(),
        partyId: z.string().optional().describe('Person or account it is about'),
        due: z.string().optional().describe('yyyy-mm-dd'),
        type: z.string().optional().describe('e.g. "Call", "Site visit" (types already in use are in tasks)'),
        assigneeIds: z.array(z.string()).optional(),
        waitingOnParty: z.boolean().optional().describe('True when this task is waiting on the linked partyId'),
      }),
      writes: true,
      skill: 'managing-projects',
      run: async (ctx, a) => {
        if (a.jobId) findJob(ctx.db, a.jobId);
        if (a.partyId) checkParty(ctx.db, a.partyId);
        for (const id of a.assigneeIds ?? []) find(ctx.db.team, id, 'team member', 'list_records with collection "team" lists them.');
        const task = buildTask({
          name: a.name,
          projectId: a.projectId,
          partyId: a.partyId,
          jobId: a.jobId,
          due: a.due,
          type: a.type,
          assignees: a.assigneeIds,
          waitingOnParty: a.waitingOnParty,
        });
        refuseIf(whyNotTask(ctx.db, task));
        const next = putTask(ctx.db, task);
        const saved = next.tasks.find((t) => t.id === task.id)!;
        await ctx.save(next);
        const project = saved.projectId ? next.projects.find((p) => p.id === saved.projectId) : undefined;
        return { ...saved, job: names(next).job(saved.jobId), ...(project ? { project: project.name } : {}) };
      },
    }),
    defineTool({
      name: 'update_task',
      title: 'Change a task',
      description: 'Changes a task\'s name, project (empty string "" detaches it; linking to a project syncs jobId), job, person or account, due date, type, assignees, waitingOnParty flag, or done state.',
      input: z.object({
        taskId: z.string(),
        name: z.string().optional(),
        projectId: z.string().optional().describe('Project id, or empty string "" to detach from a project'),
        jobId: z.string().optional().describe('Job id, or empty string "" to clear (synced from project when projectId is set)'),
        partyId: z.string().optional().describe('Person or account id, or empty string "" to clear'),
        due: z.string().optional().describe('yyyy-mm-dd, or empty string "" to clear'),
        type: z.string().optional(),
        assigneeIds: z.array(z.string()).optional(),
        waitingOnParty: z.boolean().optional(),
        done: z.boolean().optional(),
      }),
      writes: true,
      skill: 'managing-projects',
      run: async (ctx, { taskId, ...patch }) => {
        const existing = find(ctx.db.tasks, taskId, 'task', 'list_records with collection "tasks" lists them.');
        if (patch.jobId) findJob(ctx.db, patch.jobId);
        if (patch.partyId) checkParty(ctx.db, patch.partyId);
        for (const id of patch.assigneeIds ?? []) find(ctx.db.team, id, 'team member', 'list_records with collection "team" lists them.');
        const nextTask = buildTask(
          {
            name: patch.name ?? existing.name,
            ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
            ...(patch.jobId !== undefined ? { jobId: patch.jobId } : {}),
            ...(patch.partyId !== undefined ? { partyId: patch.partyId } : {}),
            ...(patch.due !== undefined ? { due: patch.due } : {}),
            ...(patch.type !== undefined ? { type: patch.type } : {}),
            ...(patch.assigneeIds !== undefined ? { assignees: patch.assigneeIds } : {}),
            ...(patch.waitingOnParty !== undefined ? { waitingOnParty: patch.waitingOnParty } : {}),
            ...(patch.done !== undefined ? { done: patch.done } : {}),
          },
          existing,
        );
        refuseIf(whyNotTask(ctx.db, nextTask));
        const nextDb = putTask(ctx.db, nextTask);
        const saved = nextDb.tasks.find((t) => t.id === nextTask.id)!;
        await ctx.save(nextDb);
        const project = saved.projectId ? nextDb.projects.find((p) => p.id === saved.projectId) : undefined;
        return { ...saved, job: names(nextDb).job(saved.jobId), ...(project ? { project: project.name } : {}) };
      },
    }),
    defineTool({
      name: 'complete_task',
      title: 'Tick off a task',
      description: 'Marks a task done (or not done again).',
      input: z.object({ taskId: z.string(), done: z.boolean().default(true) }),
      writes: true,
      skill: 'managing-projects',
      run: async (ctx, { taskId, done }) => {
        const t = find(ctx.db.tasks, taskId, 'task');
        if (t.done === done) return { ...t, unchanged: true };
        await ctx.save(setTaskDone(ctx.db, taskId, done));
        return { ...t, done };
      },
    }),
  ],
} satisfies PluginTools;

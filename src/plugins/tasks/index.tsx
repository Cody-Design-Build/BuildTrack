import { Navigate, useLocation } from 'react-router-dom';
import { FolderKanban, SquareCheck } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import ProjectsPage from './ProjectsPage';
import { ProjectPage } from './ProjectPage';
import { ProjectForm } from './ProjectForm';
import { JobTasks } from './JobTasks';
import { TaskForm } from './TaskForm';
import TriagePage from './TriagePage';
import {
  JobMailButton,
  JobOpenTasks,
  JobTaskButton,
  MyOpenTasks,
  MyTasksStat,
  PartyMailButton,
  PartyOpenTasks,
  PartyProjects,
  PartyTaskButton,
} from './Slots';

function LegacyTasksRedirect() {
  const { search, hash } = useLocation();
  const prev = new URLSearchParams(search);
  const next = new URLSearchParams();
  next.set('tab', 'tasks');
  const id = prev.get('id');
  if (id) next.set('id', id);
  if (prev.has('types')) next.set('types', prev.get('types') ?? '');
  return <Navigate to={{ pathname: '/projects', search: `?${next.toString()}`, hash }} replace />;
}

function LegacyTriageRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/email', search, hash }} replace />;
}

export default definePlugin({
  ...base,
  nav: [{ to: '/projects', label: 'Projects', icon: FolderKanban, group: 'work', order: 20 }],
  routes: [
    { path: '/projects', component: ProjectsPage },
    { path: '/projects/:id', component: ProjectPage },
    { path: '/email', component: TriagePage },
    { path: '/triage', component: LegacyTriageRedirect },
    { path: '/tasks', component: LegacyTasksRedirect },
    { path: '/to-dos', component: LegacyTasksRedirect },
  ],
  jobTabs: [{ id: 'tasks', label: 'Tasks', order: 80, component: JobTasks }],
  jobActions: [
    { id: 'task', order: 10, component: JobTaskButton },
    { id: 'mail', order: 15, component: JobMailButton },
  ],
  jobOverview: [{ id: 'open-tasks', order: 10, component: JobOpenTasks }],
  partyActions: [
    { id: 'task', order: 10, component: PartyTaskButton },
    { id: 'mail', order: 15, component: PartyMailButton },
  ],
  partySections: [
    { id: 'projects', order: 8, component: PartyProjects },
    { id: 'open-tasks', order: 10, component: PartyOpenTasks },
  ],
  homeStats: [{ id: 'my-tasks', order: 10, component: MyTasksStat }],
  homeLists: [{ id: 'my-open-tasks', order: 10, component: MyOpenTasks }],
  quickAdd: [
    { id: 'project', label: 'Project', icon: FolderKanban, order: 15, component: ProjectForm },
    { id: 'task', label: 'Task', icon: SquareCheck, order: 20, component: TaskForm },
  ],
});

import { TaskActions, TaskCreate } from './ConnectedTaskActions';
import { TaskCell } from './TaskCell';
import { Navigate, useLocation } from 'react-router-dom';
import { FolderKanban, SquareCheck } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import TasksPage from './TasksPage';
import { ProjectPage } from './ProjectPage';
import { ProjectForm } from './ProjectForm';
import { JobTasks } from './JobTasks';
import { TaskForm } from './TaskForm';
import {
  JobOpenTasks,
  JobTaskButton,
  MyOpenTasks,
  MyTasksStat,
  PartyOpenTasks,
  PartyProjects,
  PartyTaskButton,
} from './Slots';

function ProjectsRedirect() {
  const { search, hash } = useLocation();
  const next = new URLSearchParams(search);
  if (!next.has('tab')) next.set('tab', 'projects');
  return <Navigate to={{ pathname: '/tasks', search: `?${next.toString()}`, hash }} replace />;
}

function LegacyTodosRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/tasks', search, hash }} replace />;
}

export default definePlugin({
  ...base,
  explorerCell: TaskCell,
  taskActions: TaskActions,
  taskCreate: TaskCreate,
  nav: [{ to: '/tasks', label: 'Tasks', icon: SquareCheck, group: 'operations', order: 15 }],
  routes: [
    { path: '/tasks', component: TasksPage },
    { path: '/projects', component: ProjectsRedirect },
    { path: '/projects/:id', component: ProjectPage },
    { path: '/to-dos', component: LegacyTodosRedirect },
  ],
  jobTabs: [
    { id: 'tasks', label: 'Open', order: 80, component: JobTasks },
    { id: 'completed-tasks', label: 'Completed', order: 81, component: ({ job }) => <JobTasks job={job} completed /> },
  ],
  jobActions: [{ id: 'task', order: 10, component: JobTaskButton }],
  jobOverview: [{ id: 'open-tasks', order: 10, component: JobOpenTasks }],
  partyActions: [{ id: 'task', order: 10, component: PartyTaskButton }],
  partySections: [
    { id: 'projects', order: 8, component: PartyProjects },
    { id: 'open-tasks', order: 10, component: PartyOpenTasks },
  ],
  homeStats: [{ id: 'my-tasks', order: 10, component: MyTasksStat }],
  homeLists: [{ id: 'my-open-tasks', order: 10, component: MyOpenTasks }],
  quickAdd: [
    { id: 'task', label: 'Task', icon: SquareCheck, order: 15, component: TaskForm },
    { id: 'project', label: 'Project', icon: FolderKanban, order: 20, component: ProjectForm },
  ],
});

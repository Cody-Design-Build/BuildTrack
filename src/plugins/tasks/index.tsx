import { Navigate, useLocation } from 'react-router-dom';
import { SquareCheck } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import Tasks from './Tasks';
import { JobTasks } from './JobTasks';
import { TaskForm } from './TaskForm';
import { JobOpenTasks, JobTaskButton, MyOpenTasks, MyTasksStat, PartyOpenTasks, PartyTaskButton } from './Slots';

function LegacyTasksRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/tasks', search, hash }} replace />;
}

export default definePlugin({
  ...base,
  nav: [{ to: '/tasks', label: 'Tasks', icon: SquareCheck, group: 'work', order: 20 }],
  routes: [
    { path: '/tasks', component: Tasks },
    { path: '/to-dos', component: LegacyTasksRedirect },
  ],
  jobTabs: [{ id: 'tasks', label: 'Tasks', order: 80, component: JobTasks }],
  jobActions: [{ id: 'task', order: 10, component: JobTaskButton }],
  jobOverview: [{ id: 'open-tasks', order: 10, component: JobOpenTasks }],
  partyActions: [{ id: 'task', order: 10, component: PartyTaskButton }],
  partySections: [{ id: 'open-tasks', order: 10, component: PartyOpenTasks }],
  homeStats: [{ id: 'my-tasks', order: 10, component: MyTasksStat }],
  homeLists: [{ id: 'my-open-tasks', order: 10, component: MyOpenTasks }],
  quickAdd: [{ id: 'task', label: 'Task', icon: SquareCheck, order: 20, component: TaskForm }],
});

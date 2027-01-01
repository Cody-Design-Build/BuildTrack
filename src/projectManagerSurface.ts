import type { Surface } from './surface';

// Expand the common starter in the browser, then validate and review it like any custom definition.
export function projectManagerSurface(name: string): Surface {
  return {
    name, layout: 'application',
    pages: [
      {
        id: 'morning-briefing', title: 'Morning Briefing', blocks: [],
        composition: {
          filters: { assignee: 'me' },
          rows: [
            [{ kind: 'metric', title: 'My overdue tasks', source: 'tasks', status: 'Open', due: 'overdue' }],
            [{ kind: 'list', title: 'My open tasks', source: 'tasks', status: 'Open', groupBy: 'job' }],
          ],
        },
      },
      {
        id: 'jobs', title: 'Jobs', blocks: [],
        composition: { rows: [[{ kind: 'table', title: 'Jobs', source: 'jobs' }]] },
      },
      {
        id: 'outstanding-tasks', title: 'Outstanding Tasks', blocks: [],
        view: { title: 'Outstanding Tasks', source: 'tasks', status: 'Open', groupBy: 'job' },
      },
      {
        id: 'contacts', title: 'Contacts', blocks: [],
        composition: { rows: [[{ kind: 'table', title: 'Contacts', source: 'contacts', sort: 'name' }]] },
      },
    ],
  };
}

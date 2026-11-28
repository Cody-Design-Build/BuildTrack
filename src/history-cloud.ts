// History from the database for the open company, read by core (src/core/history/query.ts),
// which the agent server uses too.
import type { TeamMember } from './data';
import { cloud, currentCompany, savePending } from './cloud';
import { readHistory } from './core/history/query';
import type { HistorySource } from './core/history/source';

/** `team` is `db.team`, to name the people behind the accounts. */
export function cloudHistory(team: TeamMember[]): HistorySource {
  return {
    async list(filter) {
      await savePending(); // so a change made a moment ago is listed
      const company = currentCompany();
      if (!company) throw new Error('No company is open');
      return readHistory(cloud!, company, team, filter);
    },
  };
}

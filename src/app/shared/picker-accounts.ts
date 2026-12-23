import { Account } from '../services/api.service';

/**
 * The accounts an edit form offers: the active ones, plus the archived account the edited record
 * already uses (named "<name> (Archived)"), so that record can be edited without losing its account.
 */
export function pickerAccounts(active: Account[], all: Account[], usedIds: (string | null | undefined)[]): Account[] {
  const extra = all
    .filter(a => a.archivedAt && usedIds.includes(a.id) && !active.some(x => x.id === a.id))
    .map(a => ({ ...a, name: `${a.name} (Archived)` }));
  return extra.length ? [...active, ...extra] : active;
}

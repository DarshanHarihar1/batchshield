export const SIGNAL_FILTER_NAME = 'Suspected lot signals';

export type SavedFilter = { id: string; name: string; jql: string };

export function signalFilterJql(projectKey: string): string {
  const key = /^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey) ? projectKey : `"${projectKey.replace(/"/g, '\\"')}"`;
  return `project = ${key} ORDER BY created DESC`;
}

export async function ensureSignalFilter(
  projectKey: string,
  deps: {
    findFilters(name: string): Promise<SavedFilter[]>;
    createFilter(name: string, jql: string): Promise<SavedFilter>;
    updateFilter(id: string, name: string, jql: string): Promise<SavedFilter>;
  },
): Promise<SavedFilter> {
  const jql = signalFilterJql(projectKey);
  const found = await deps.findFilters(SIGNAL_FILTER_NAME);
  const match = found.find((filter) => filter.name === SIGNAL_FILTER_NAME);
  if (!match) return deps.createFilter(SIGNAL_FILTER_NAME, jql);
  if (match.jql === jql) return match;
  return deps.updateFilter(match.id, SIGNAL_FILTER_NAME, jql);
}

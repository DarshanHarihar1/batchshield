import { gapFill } from './adapters/llm';
import { deleteTicket, getConfig, getTicket, putTicket } from './adapters/kvs';
import { readIssueForIntake } from './adapters/jira';
import type { BsConfig } from './application/config';
import { ingestTicket, type IngestDeps } from './application/ingest-ticket';
import { recompute } from './application/recompute';
import { buildDeps } from './wiring';

type IssueEvent = {
  issue?: {
    id?: string | number;
    key?: string;
    fields?: { project?: { id?: string | number } };
  };
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function intakeDeps(config: BsConfig): IngestDeps {
  return {
    config,
    readIssue: (id) => readIssueForIntake(id, config),
    getTicket,
    putTicket,
    deleteTicket,
    gapFill: async (text, codes) => {
      const result = await gapFill(text, codes);
      if (result.ok) return { ok: true, facts: result.facts };
      return { ok: false, error: result.error };
    },
    now: () => new Date().toISOString(),
  };
}

export async function onIssueEvent(event: IssueEvent | undefined): Promise<void> {
  const key = event && event.issue && typeof event.issue.key === 'string' ? event.issue.key : null;
  try {
    const config = await getConfig();
    if (!config) {
      console.log(JSON.stringify({ bs: 'intake', skipped: 'no-config' }));
      return;
    }
    const project = event && event.issue && event.issue.fields && event.issue.fields.project;
    const projectId = project && (typeof project.id === 'string' || typeof project.id === 'number')
      ? String(project.id)
      : '';
    if (!config.mapping.projectIds.includes(projectId)) return;

    const issue = event && event.issue;
    const issueId = issue && (typeof issue.id === 'string' || typeof issue.id === 'number')
      ? String(issue.id)
      : '';
    if (!issueId) {
      console.log(JSON.stringify({ bs: 'intake', key, error: 'missing issue id' }));
      return;
    }

    const started = Date.now();
    const result = await ingestTicket(issueId, intakeDeps(config));
    console.log(JSON.stringify({
      bs: 'intake',
      key,
      outcome: result.outcome,
      reason: result.reason ?? null,
      ms: Date.now() - started,
    }));
    if (result.outcome === 'STORED' || result.removed) {
      const now = Date.now();
      await recompute(buildDeps(), { nowMs: now, runAutomatic: true, deadlineMs: started + 22_000 }); // Assumes the 25 s function cap; leftovers resume on the next recompute
    }
  } catch (error) {
    console.log(JSON.stringify({ bs: 'intake', key, error: errorText(error) }));
  }
}

export async function onSchedule(): Promise<void> {
  const started = Date.now();
  try {
    await recompute(buildDeps(), { nowMs: started, runAutomatic: true, deadlineMs: started + 100_000 });
    console.log(JSON.stringify({ bs: 'schedule', ms: Date.now() - started }));
  } catch (error) {
    console.log(JSON.stringify({ bs: 'schedule', error: errorText(error) }));
  }
}

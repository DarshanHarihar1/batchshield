import { gapFill } from './adapters/llm';
import { deleteInvestigationRecord, deleteTicket, getConfig, getTicket, listInvestigations, putTicket } from './adapters/kvs';
import { readIssueForIntake } from './adapters/jira';
import { deleteLedger } from './adapters/ces';
import type { BsConfig } from './application/config';
import { ingestTicket, type IngestDeps } from './application/ingest-ticket';
import { recompute } from './application/recompute';
import { buildDeps } from './wiring';

type IssueEvent = {
  eventType?: string;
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

/** Someone deleted an investigation's Jira issue: drop the record so the lot can open a fresh one if it is still suspected. */
async function forgetInvestigation(issueId: string): Promise<boolean> {
  const match = (await listInvestigations()).find((item) => item.investigationIssueId === issueId);
  if (!match) return false;
  // Ids repeat for the same lot episode, so a kept ledger would make the next investigation skip its writes.
  await deleteLedger(match.investigationId);
  await deleteInvestigationRecord(match.investigationId);
  return true;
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
    const issue = event && event.issue;
    const issueId = issue && (typeof issue.id === 'string' || typeof issue.id === 'number')
      ? String(issue.id)
      : '';
    if (!config.mapping.projectIds.includes(projectId)) {
      if (event?.eventType === 'avi:jira:deleted:issue' && issueId && (await forgetInvestigation(issueId))) {
        console.log(JSON.stringify({ bs: 'investigation-deleted', key }));
        const now = Date.now();
        await recompute(buildDeps(), { nowMs: now, runAutomatic: true, deadlineMs: now + 22_000 });
      }
      return;
    }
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

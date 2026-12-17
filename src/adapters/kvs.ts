import { kvs, WhereConditions } from '@forge/kvs';
import { storageProblem } from '../core/storage';
import type {
  Approval,
  EvidenceItem,
  Investigation,
  Lot,
  OutcomeRecord,
  Policy,
  Proposal,
} from '../core/index';
import type { BsConfig } from '../application/config';
import type { DemoRunRecord } from '../application/demo-run';
import type { TicketRecord } from '../application/ingest-ticket';
import type { ProvisionRecord } from '../application/provision';

// Every app key starts with this. Bump the version segment if the shape changes.
const PREFIX = 'bs:v1:';

function storageKey(suffix: string): string {
  return `${PREFIX}${suffix}`;
}

async function putValue(key: string, value: unknown): Promise<void> {
  const problem = storageProblem(key, value);
  if (problem) throw new Error(problem);
  await kvs.set(key, value);
}

type Row<T> = { key: string; value: T };

/** Pages `kvs.query().where('key', beginsWith).cursor().limit(100).getMany()` until the cursor ends. */
async function listPrefix<T>(suffixPrefix: string): Promise<Row<T>[]> {
  const prefix = storageKey(suffixPrefix);
  const rows: Row<T>[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = cursor
      ? await kvs.query().where('key', WhereConditions.beginsWith(prefix)).cursor(cursor).limit(100).getMany<T>()
      : await kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100).getMany<T>();
    for (const row of page.results) {
      if (typeof row.key === 'string' && row.key.startsWith(prefix)) rows.push({ key: row.key, value: row.value });
    }
    if (!page.nextCursor || page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }
  return rows;
}

export async function getConfig(): Promise<BsConfig | undefined> {
  return kvs.get<BsConfig>(storageKey('config'));
}

export async function setConfig(config: BsConfig): Promise<void> {
  await putValue(storageKey('config'), config);
}

export async function putLot(lot: Lot): Promise<void> {
  await putValue(storageKey(`lot:${lot.lotId}:${lot.revision}`), lot);
  await putValue(storageKey(`lot-head:${lot.lotId}`), lot.revision);
}

export async function listCurrentLots(): Promise<Lot[]> {
  const heads = await listPrefix<string>('lot-head:');
  const lots: Lot[] = [];
  const headPrefix = storageKey('lot-head:');
  for (const head of heads) {
    const lotId = head.key.slice(headPrefix.length);
    if (!lotId || typeof head.value !== 'string') continue;
    const lot = await kvs.get<Lot>(storageKey(`lot:${lotId}:${head.value}`));
    if (lot) lots.push(lot);
  }
  return lots;
}

export async function putPolicy(policy: Policy): Promise<void> {
  await putValue(storageKey(`policy:${policy.policyId}:${policy.revision}`), policy);
  await putValue(storageKey(`policy-head:${policy.componentFamily}`), {
    policyId: policy.policyId,
    revision: policy.revision,
  });
}

export async function getActivePolicy(componentFamily: string): Promise<Policy | undefined> {
  const head = await kvs.get<{ policyId?: string; revision?: string }>(storageKey(`policy-head:${componentFamily}`));
  if (!head || typeof head.policyId !== 'string' || typeof head.revision !== 'string') return undefined;
  return kvs.get<Policy>(storageKey(`policy:${head.policyId}:${head.revision}`));
}

export async function getTicket(issueId: string): Promise<TicketRecord | undefined> {
  return kvs.get<TicketRecord>(storageKey(`ticket:${issueId}`));
}

export async function putTicket(record: TicketRecord): Promise<void> {
  await putValue(storageKey(`ticket:${record.ticket.issueId}`), record);
}

export async function listTickets(): Promise<TicketRecord[]> {
  const rows = await listPrefix<TicketRecord>('ticket:');
  return rows.map((row) => row.value);
}

export async function listExtraEvidence(): Promise<EvidenceItem[]> {
  const rows = await listPrefix<EvidenceItem>('evidence:');
  return rows.map((row) => row.value);
}

export async function putEvidence(item: EvidenceItem): Promise<void> {
  await putValue(storageKey(`evidence:${item.evidenceId}`), item);
}

export async function getInvestigation(id: string): Promise<Investigation | undefined> {
  return kvs.get<Investigation>(storageKey(`investigation:${id}`));
}

export async function putInvestigation(investigation: Investigation): Promise<void> {
  await putValue(storageKey(`investigation:${investigation.investigationId}`), investigation);
}

export async function getOpenInvestigationId(lotId: string): Promise<string | undefined> {
  const value = await kvs.get<string>(storageKey(`investigation-by-lot:${lotId}`));
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export async function setOpenInvestigationId(lotId: string, id: string): Promise<void> {
  await putValue(storageKey(`investigation-by-lot:${lotId}`), id);
}

export async function listInvestigations(): Promise<Investigation[]> {
  const rows = await listPrefix<Investigation>('investigation:');
  return rows.map((row) => row.value).filter((value) => !!value && typeof value.investigationId === 'string');
}

export async function getProposal(id: string): Promise<Proposal | undefined> {
  return kvs.get<Proposal>(storageKey(`proposal:${id}`));
}

export async function putProposal(proposal: Proposal): Promise<void> {
  await putValue(storageKey(`proposal:${proposal.proposalId}`), proposal);
}

export async function getApproval(proposalId: string): Promise<Approval | undefined> {
  return kvs.get<Approval>(storageKey(`approval:${proposalId}`));
}

export async function putApproval(approval: Approval): Promise<void> {
  await putValue(storageKey(`approval:${approval.proposalId}`), approval);
}

export async function putOutcome(record: OutcomeRecord): Promise<void> {
  const key = storageKey(`outcome:${record.investigationId}:${record.unitId}:${record.recordedAt}`);
  await putValue(key, record);
}

export async function getDemoRun(): Promise<DemoRunRecord | undefined> {
  return kvs.get<DemoRunRecord>(storageKey('demo-run'));
}

export async function putDemoRun(record: DemoRunRecord): Promise<void> {
  await putValue(storageKey('demo-run'), record);
}

export async function getProvision(): Promise<ProvisionRecord | undefined> {
  return kvs.get<ProvisionRecord>(storageKey('provision'));
}

export async function putProvision(record: ProvisionRecord): Promise<void> {
  await putValue(storageKey('provision'), record);
}

export async function deleteTicket(issueId: string): Promise<void> {
  await kvs.delete(storageKey(`ticket:${issueId}`));
}

export async function deleteEvidence(evidenceId: string): Promise<void> {
  await kvs.delete(storageKey(`evidence:${evidenceId}`));
}

export async function deleteEvidenceForIssues(issueIds: string[]): Promise<void> {
  const wanted = new Set(issueIds);
  const rows = await listExtraEvidence();
  for (const item of rows) {
    if (wanted.has(item.issueId)) await deleteEvidence(item.evidenceId);
  }
}

export async function deleteInvestigationRecord(id: string): Promise<void> {
  const stored = await getInvestigation(id);
  if (stored) {
    const open = await getOpenInvestigationId(stored.lotId);
    if (open === id) await kvs.delete(storageKey(`investigation-by-lot:${stored.lotId}`));
  }
  await kvs.delete(storageKey(`investigation:${id}`));
}

export async function listOutcomes(investigationId: string): Promise<OutcomeRecord[]> {
  const rows = await listPrefix<OutcomeRecord>(`outcome:${investigationId}:`);
  return rows
    .map((row) => row.value)
    .filter((value): value is OutcomeRecord => !!value && value.investigationId === investigationId);
}

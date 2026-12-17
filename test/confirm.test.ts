import { describe, expect, it } from 'vitest';
import type { EvidenceItem } from '../src/core/index';
import type { BsConfig } from '../src/application/config';
import { confirmEvidence } from '../src/application/confirm';
import type { AppDeps } from '../src/application/deps';
import type { TicketRecord } from '../src/application/ingest-ticket';

const T = '2026-12-17T12:00:00.000Z';

function ticket(): TicketRecord {
  return {
    ticket: {
      issueId: '1',
      key: 'RMA-1',
      projectId: 'p',
      createdAt: T,
      reportedAt: T,
      serial: { value: 'VH3-B2609-00412', source: 'REQUEST_FORM' },
      installerCertified: 'unknown',
      attributes: { inWarranty: 'unknown' },
      sourceVersion: 'v',
    },
    descriptionDigest: 'd',
    ingestedAt: T,
  };
}

function deps() {
  const evidence: EvidenceItem[] = [];
  const config: BsConfig = {
    installationId: 'install-1',
    mapping: { projectIds: ['p'], fields: {} },
    faultCodes: [{ code: 'E-RLY-07' }],
  };
  const stored = ticket();
  const app: AppDeps = {
    getConfig: async () => config,
    listTickets: async () => [stored],
    getTicket: async (id) => (id === stored.ticket.issueId ? stored : undefined),
    listExtraEvidence: async () => evidence.map((item) => ({ ...item, supersedes: [...item.supersedes] })),
    putEvidence: async (item) => {
      evidence.push(item);
    },
    listCurrentLots: async () => [],
    getActivePolicy: async () => undefined,
    getInvestigation: async () => undefined,
    putInvestigation: async () => {},
    getOpenInvestigationId: async () => undefined,
    setOpenInvestigationId: async () => {},
    listInvestigations: async () => [],
    getProposal: async () => undefined,
    putProposal: async () => {},
    getApproval: async () => undefined,
    putApproval: async () => {},
    listLedger: async () => [],
    putLedger: async () => {},
    putOutcome: async () => {},
    listOutcomes: async () => [],
    acquireLock: async () => 'ACQUIRED',
    releaseLock: async () => {},
    createIssue: async () => {
      throw new Error('unexpected create');
    },
    findIssuesByMarker: async () => ({ complete: true, found: [] }),
    postInternalComment: async () => {
      throw new Error('unexpected comment');
    },
    postComment: async () => {
      throw new Error('unexpected comment');
    },
    findCommentsByMarker: async () => ({ complete: true, found: [] }),
    readIssueAssignment: async () => ({ origin: 'https://example.atlassian.net' }),
    assignIssue: async () => {
      throw new Error('unexpected assign');
    },
    postApproverComment: async () => {
      throw new Error('unexpected approver comment');
    },
    linkIssues: async () => {
      throw new Error('unexpected link');
    },
    findLink: async () => ({ complete: true, found: [] }),
    visibleIssueIds: async (ids) => new Set(ids),
    canSeeIssue: async () => true,
    displayName: async () => '',
    attachIssueFile: async () => {
      throw new Error('unexpected attachment');
    },
    nowMs: () => Date.parse(T),
  };
  return { app, evidence };
}

describe('confirmEvidence', () => {
  it('rejects unknown, a bad key, a bad source, and an unstored ticket', async () => {
    const { app } = deps();
    expect((await confirmEvidence({ issueId: '1', key: 'INSTALLER_CERTIFIED', value: 'unknown', source: 'AGENT_CONFIRMED' }, 'admin', app)).ok).toBe(false);
    expect((await confirmEvidence({ issueId: '1', key: 'NOPE', value: true, source: 'AGENT_CONFIRMED' }, 'admin', app)).ok).toBe(false);
    expect((await confirmEvidence({ issueId: '1', key: 'INSTALLER_CERTIFIED', value: true, source: 'REQUEST_FORM' }, 'admin', app)).ok).toBe(false);
    const missing = await confirmEvidence({ issueId: 'missing', key: 'SERIAL', value: 'VH3-B2609-00412', source: 'AGENT_CONFIRMED' }, 'admin', app);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toBe('NOT_STORED');
  });

  it('supersedes the previous confirmation when the value is corrected', async () => {
    const { app, evidence } = deps();
    const first = await confirmEvidence({
      issueId: '1',
      key: 'INSTALLER_CERTIFIED',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'admin', app);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await confirmEvidence({
      issueId: '1',
      key: 'INSTALLER_CERTIFIED',
      value: false,
      source: 'TECH_INSPECTION',
    }, 'admin', app);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.previous).toEqual([true]);
    const stored = evidence.find((item) => item.evidenceId === second.evidenceId);
    expect(stored?.supersedes).toEqual([first.evidenceId]);
    expect(stored?.value).toBe(false);
    expect(stored?.confirmed).toBe(true);
  });
});

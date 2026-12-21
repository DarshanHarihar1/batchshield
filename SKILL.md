# BatchShield

BatchShield reads RMA requests, flags a lot when returns run well above the baseline, and says which units can go to a field repair. A suspected signal is not a confirmed defect.

## Connect

MCP URL: `https://mcp.atlassian.com/forge/0ddb0864-6b8a-4d2e-83fd-db7c52173824`

A site admin enables the tools once per site: Atlassian Administration → Apps → Sites → (site) → Connected apps → BatchShield → Details → Tools → Enable tools.

The tools run as the person who is signed in. They return nothing that person cannot fully see.

## Tools

Call these when no Jira issue is open by passing `issueKey` (for example `RMA-4`), `serial`, or `lotId`. If an issue is open, the Jira issue is used and those inputs are not required.

### bs-lot-status

Lists suspected lots and what is still pending. Pass `lotId` to ask for one lot, or leave it empty to list every suspected lot.

Each lot includes the product, status, units counted, shipped units, multiplier, expected count, counts by state, units that need evidence and the missing evidence labels, proposal status, and money in dollars (proposed, applied, under review, realised estimate). Supplier and component lot are included when the lot has them. The investigation key is included only when the caller can see that issue.

A lot whose unit tickets the caller cannot all see comes back as `lotId`, `partial: true`, `visible`, and `total` only.

### bs-check-hold

Checks whether a hold covers every unit tied to the suspect part batch (complete) and holds nothing extra (minimal). Pass `lotId` or `issueKey`. Pass `ranges` to check a proposal, for example `B26-09 all; B26-10 VH3-B2610-00101-VH3-B2610-00150`. Leave `ranges` empty to check the stored hold. Each gap names the reported serials that prove it.

### bs-explain-unit

Explains one unit or the units on an issue: which rule applied, which evidence is missing, and its source. Pass `issueKey`, or `serial` for one unit.

### bs-draft-evidence-request

Drafts the customer evidence request as an internal comment. Pass `issueKey` or `serial`. The draft is internal. A person checks it and sends it.

### bs-safety-brief

Writes or updates the safety assessment brief on the open investigation. Pass `issueKey` or `lotId`. `lotId` uses the open investigation for that lot. The brief is a suspected signal, not a confirmed defect, and it is not a regulatory filing.

## Flow

1. `bs-lot-status` to see which lots look suspicious and what is pending.
2. `bs-check-hold` before suggesting any hold.
3. `bs-explain-unit` with an `issueKey` or `serial` from that lot.
4. `bs-draft-evidence-request` for a unit that needs evidence.
5. `bs-safety-brief` with the `issueKey` or `lotId` when the safety assessment should be updated.

## Rules

- Report the `message` each tool returns. If it says nothing was posted, do not say that something changed.
- Say "suspected signal, not a confirmed defect".
- Drafts are internal. A person sends them.
- If a tool returns `NOT_VISIBLE`, say the caller cannot see every ticket involved.
- Never invent numbers, serials, or dates.
- Never suggest a hold that leaves a gap. Say which units would be left out.

## Automation

**Get BatchShield lot status** runs inside a Jira automation rule as the app. Put `{{issue.key}}` in the request key field. The output smart value is `fetchedBatchshieldLotstatus` (the GET verb, the `batchshield` domain, and the `lotstatus` entity).

### Notify when a lot is on hold

1. When an RMA request is created.
2. Get BatchShield lot status, with request key `{{issue.key}}`.
3. If `{{fetchedBatchshieldLotstatus.hold}}` does not equal `none`.
4. Add an internal comment, or notify Slack: `Lot {{fetchedBatchshieldLotstatus.lotId}} is on {{fetchedBatchshieldLotstatus.hold}} hold`.

That comment reads "Lot B26-09 is on quarantine hold" when the lot is B26-09 and the hold is quarantine. `hold` is `none`, `quarantine`, `inspect before use`, or `contained`.

### Explain the units with the agent

This rule needs Rovo.

1. When an RMA request is created.
2. Use agent BatchShield, with the prompt `Explain the units on {{issue.key}}`.
3. Add an internal comment with `{{agentResponse}}`.

Agents started by Automation only run read actions, so they explain. Drafting and posting stay a person's click.

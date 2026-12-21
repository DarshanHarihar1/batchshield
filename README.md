# BatchShield

![BatchShield](thumbnail.png)

BatchShield is a Forge app for Jira Service Management. It watches hardware return (RMA) requests, spots when one manufacturing lot is coming back far more often than its baseline, and opens a restricted investigation with a linked product-safety assessment. For each returned unit it shows which repair route the evidence supports (field repair kit, replacement, or more evidence needed) and why. Nothing is routed until a named approver approves the plan.

A suspected lot signal is not a confirmed defect. BatchShield says so everywhere it reports one.

## What it does

- **Reads every RMA request** as it is created or edited: serial, batch, fault code, and the evidence fields. When a customer writes the serial only in the description, BatchShield extracts it and marks it unconfirmed.
- **Resolves each unit to its lot** by serial range or batch number, and merges duplicate requests for the same unit.
- **Detects a lot signal** when a lot's count of a fault crosses its baseline rate for the window (for example, 5 units against 0.6 expected).
- **Opens an investigation and a safety assessment** in a restricted project, links them to the requests, and keeps them up to date hourly.
- **Decides each unit** from confirmed evidence against the active policy: eligible for field repair, excluded (for example, physical damage), or needs evidence. Shows the rule and the source of each piece of evidence.
- **Builds a routing plan with money**: proposed, applied, under review, and realised estimate. An approver approves it in the panel. A plan that changes after approval shows what changed.
- **Flags a shared part batch**: when lots carry the same supplier component batch, BatchShield adds their reports together, so a lot that looks normal on its own is still flagged when its part batch is failing.
- **Checks the hold (hold check)**: a containment hold is a set of serial ranges. BatchShield works out which units must be held (the suspect lot, plus every lot that shares the failing part batch) and says whether the hold is complete (nothing that must be held is left out) and minimal (nothing extra is held). Each gap names the reported serials that prove it. A hold with a gap is refused unless someone writes a reason, which is kept. **Hold the certified scope** sets the exact required ranges in one click.
- **Records the fix cut-in**: enter the first serial built with the fix. Reports from units built after it show the fix did not hold, and those units stay in the safety scope.
- **Recall precedent**: the safety assessment compares the lot's report count with 94 public U.S. CPSC recall notices for chargers, power supplies and power banks with fire, burn or shock hazards (a bundled public-domain snapshot, so nothing leaves Atlassian). Example: "33 recalls; the median firm had received 6 reports when it recalled. This lot has 10." The three closest notices are linked. It is labelled precedent, not legal advice and not a filing.
- **Next step**: the panel opens with the one thing the viewer should do now, such as closing a hold gap, approving the plan or getting evidence, and a line saying where the open request stands.
- **BatchShield lots page** (Apps → BatchShield lots): every lot with its count against the expected rate, the shared part batch, the estimates, the open investigation, and the hold check.
- **Rovo agent** (`BatchShield`): lists suspected lots, explains units, checks a hold, drafts the customer evidence request as an internal comment, and writes the safety brief. It acts as the signed-in user and never posts the same thing twice. Before it suggests any hold it checks it, and it refuses a hold that leaves a gap, naming the units left out.
- **MCP tools**: the same five actions are available to Rovo Studio agents and to external MCP clients such as Claude or Cursor. See [SKILL.md](SKILL.md).

## Permissions

- The issue panel shows only what the viewer can see. A user who cannot open every ticket in a lot sees "Partial view: N of M" and cannot approve.
- Investigation and safety issues live in a project with its own permission scheme. A support agent without access never sees their keys. Jira Free has no custom permission schemes: there Provision leaves the project unrestricted and says so, and the panel still hides keys a viewer cannot open.
- Agent and MCP actions run as the calling user. Inputs such as an issue key are looked up as that user, so they cannot widen access.
- Setup actions are accepted only from the admin setup page.

## Install and set up

1. Open the installation link and install BatchShield on a Jira site with Jira Service Management.
2. Go to **Jira settings → Apps → BatchShield setup**.
3. Click **Provision**. It creates or reuses the RMA service project, the BS fields and their screens, the "Return Merchandise Authorization" request type with its intake form, and the restricted investigation project. Each step shows its status, and you can run it again safely.
4. In the request type settings, put "Return Merchandise Authorization" in a portal group (Jira has no API for this). Readiness links to the page.
5. Click **Check readiness**. Every item should be green.
6. Click **Start or resume demo run**. It loads the demo lots and policy, creates 10 demo requests (labelled `bs-demo`, summaries start with `[Demo]`), confirms their evidence, and stops at **Demo ready** with links to the investigation and safety assessment. **Clean up demo run** deletes only what the run created. Two of the demo requests go to a second desk, RMA-EU, which only admins can browse, so an agent outside it sees "Partial view" in the panel. Demo lots and the demo policy stay loaded.

### Try it in five minutes

On a site where the demo is ready:

1. Open any `[Demo]` request on lot B26-09 and click the **BatchShield** icon under the summary (Jira opens app panels on request). The panel opens with **Next step**.
2. **Signal**: 10 units against about 0.6 expected in 90 days. **Shared part batch**: lot B26-10 shares relay batch NC-RLY-2609 and is flagged though it looks normal on its own.
3. **Containment → Hold check**: the demo hold covers serials 00400–00499 only, so it reads "Not complete: 2 gaps", one for the rest of B26-09 and one for B26-10, each with its evidence.
4. Under **Change the hold**, clear **Reason for leaving a gap** and click **Save hold**. The save is refused and the gaps are listed. Then click **Hold the certified scope**: the check reads "Complete and minimal: 280 units across B26-09 and B26-10", and **Next step** moves on to the evidence that is missing.
5. **Safety assessment → Recall precedent**: how this lot's count compares with real CPSC recalls of chargers, with links to the notices.
6. Open a B26-10 request (`[Demo] VH3-B2610-00101`): the panel says whether that lot is inside the hold.
7. With Rovo, ask the BatchShield agent: "For lot B26-09, quarantine only VH3-B2609-00400 to VH3-B2609-00499. Is that enough?" It checks the hold and refuses, naming the units left out.
8. Raise a new request on the portal with serial VH3-B2609-00431, fault E-RLY-07, installer certified yes. The lot count goes up by one. Delete the request and the count goes back down.

### Rovo agent

The agent needs Rovo on the site. Open any RMA request and click **Ask BatchShield** in the panel, or pick BatchShield in Rovo chat.

### MCP

1. A site admin enables the tools once: **Atlassian Administration → Apps → Sites → (site) → Connected apps → BatchShield → Details → Tools → Enable tools**.
2. Add the MCP server `https://mcp.atlassian.com/forge/0ddb0864-6b8a-4d2e-83fd-db7c52173824` to your client and sign in.
3. Ask, for example, "Which lots look suspicious?" or "Explain the units on RMA-4".

## Automation

**Get BatchShield lot status** is a Jira automation action. It runs as the app, with no signed-in user, and returns lot-level facts only: the lot, the signal, the multiplier, the hold, the open investigation key, and one summary sentence. It does not return serials, unit lists, customer details, or money.

In the action's request key field, use `{{issue.key}}`. The form sends that value with `view.submit`, and Automation passes the resolved key to the function as `issueKey`. A blank key returns an `errors` list, which stops the rule and tells the rule owner. An unknown request does not stop the rule: `signal` is `no lot` and the summary says no lot matches.

Forge builds the output smart value from the action verb, the output domain, and the entity name. GET + `batchshield` + `lotstatus` is `fetchedBatchshieldLotstatus`, the same pattern as `fetchedJiraRequirement` in the Forge automation tutorial.

- `{{fetchedBatchshieldLotstatus.lotId}}`
- `{{fetchedBatchshieldLotstatus.signal}}` is `suspected`, `normal`, `not enough data`, or `no lot`
- `{{fetchedBatchshieldLotstatus.multiplier}}`
- `{{fetchedBatchshieldLotstatus.hold}}` is `none`, `quarantine`, `inspect before use`, or `contained`
- `{{fetchedBatchshieldLotstatus.investigationKey}}`
- `{{fetchedBatchshieldLotstatus.summary}}`

### Notify when a lot is on hold

1. When an RMA request is created.
2. Get BatchShield lot status, with request key `{{issue.key}}`.
3. If `{{fetchedBatchshieldLotstatus.hold}}` does not equal `none`.
4. Add an internal comment, or notify Slack: `Lot {{fetchedBatchshieldLotstatus.lotId}} is on {{fetchedBatchshieldLotstatus.hold}} hold`.

That comment reads "Lot B26-09 is on quarantine hold" when the lot is B26-09 and the hold is quarantine.

### Explain the units with the agent

This rule needs Rovo.

1. When an RMA request is created.
2. Use agent BatchShield, with the prompt `Explain the units on {{issue.key}}`.
3. Add an internal comment with `{{agentResponse}}`.

Agents started by Automation only run read actions, so they explain. Drafting and posting stay a person's click. `bs-draft-evidence-request` and `bs-safety-brief` are create actions, and an agent started by Automation does not run them.

## How it is built

- `src/core/` — the rules engine: normalising requests, lot resolution, signal detection, unit decisions, plans, and the safety brief. Pure functions with no Forge imports.
- `src/application/` — use cases: ingest, recompute, approve and execute, confirm evidence, record outcomes, the agent actions, lot status, setup, and the demo run.
- `src/adapters/` — Jira, JSM, Forms, KVS storage, and the LLM calls.
- `src/frontend/` — the issue panel and the setup page (UI Kit).
- `src/triggers.ts`, `src/agent.js`, `src/index.js` — Forge entry points for events, the hourly run, agent actions, and resolvers.

Writes carry a `[BS:<id>]` marker so every step can be retried without duplicates. Long work runs in time-boxed chunks under the 25-second resolver limit and resumes on the next call or the hourly run.

## Development

```bash
npm install
npm test           # vitest
npm run typecheck
npx forge lint
forge deploy -e development
```

## Limits

- Portal group placement of the request type is manual.
- AI spend is capped at $2 a month per site. Once it is reached, the evidence request draft and the safety brief use plain templates, and a serial missing from a request is left for a person to fill in. The rules keep working.
- The LLM does two things: it words the evidence request draft and the safety brief summary, and it reads a missing serial or fault code from the customer's own text. A value read that way is always marked unconfirmed and must be confirmed by a person before a unit can be eligible. Eligibility, counts and dollar figures come from rules, never from the model.

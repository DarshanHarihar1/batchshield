---
name: lot-investigation
description: Use when a person asks which lot an RMA request belongs to, whether the signal is suspected, what hold is on the lot, whether a hold covers every unit tied to the suspect part batch, which units need evidence, or whether to draft the evidence request or update the safety brief.
allowed-tools: bs-lot-status bs-check-hold bs-explain-unit bs-draft-evidence-request bs-safety-brief
---

# Lot investigation

Follow this order. Stop when the person has what they asked for.

1. Call `bs-lot-status` first. It finds the lot, the hold, and the plan state. Pass `lotId` to ask for one lot. When no request is open, pass `issueKey` or `serial`.
2. Call `bs-check-hold` before you suggest any hold. Pass `lotId` or `issueKey`. Pass `ranges` when the person proposes a scope, for example `B26-09 all`. Leave `ranges` empty to check the stored hold.
3. Call `bs-explain-unit` for each unit that lot status says needs evidence. Pass that unit's `issueKey` or `serial`.
4. Call `bs-draft-evidence-request` only when the person asks to draft, and only for a unit that needs evidence. One call per unit. The draft is internal. The assignee checks it, then sends it.
5. Call `bs-safety-brief` only when the person asks to write or update the safety assessment brief. Pass the `issueKey` or `lotId`.

## Rules

- Report only what the actions return. Repeat each action's message. Do not add numbers, serials, or dates the action did not return.
- Say "suspected signal, not a confirmed defect".
- If an action returns NOT_VISIBLE, say the user can't see every ticket involved.
- If an action says nothing was posted, do not claim that something was posted.
- Never suggest a hold that leaves a gap in the certificate. If asked to, say which units would be left out and refuse.

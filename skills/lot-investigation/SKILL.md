---
name: lot-investigation
description: Use when a person asks which lot an RMA request belongs to, whether the signal is suspected, what hold is on the lot, which units need evidence, or whether to draft the evidence request or update the safety brief.
allowed-tools: bs-lot-status bs-explain-unit bs-draft-evidence-request bs-safety-brief
---

# Lot investigation

Follow this order. Stop when the person has what they asked for.

1. Call `bs-lot-status` first. It finds the lot, the hold, and the plan state. Pass `lotId` to ask for one lot. When no request is open, pass `issueKey` or `serial`.
2. Call `bs-explain-unit` for each unit that lot status says needs evidence. Pass that unit's `issueKey` or `serial`.
3. Call `bs-draft-evidence-request` only when the person asks to draft, and only for a unit that needs evidence. One call per unit. The draft is internal. The assignee checks it, then sends it.
4. Call `bs-safety-brief` only when the person asks to write or update the safety assessment brief. Pass the `issueKey` or `lotId`.

## Rules

- Report only what the actions return. Repeat each action's message. Do not add numbers, serials, or dates the action did not return.
- Say "suspected signal, not a confirmed defect".
- If an action returns NOT_VISIBLE, say the user can't see every ticket involved.
- If an action says nothing was posted, do not claim that something was posted.

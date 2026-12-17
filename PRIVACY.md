# BatchShield privacy policy

Last updated: December 17, 2026

BatchShield is a Forge app that runs on Atlassian's platform. It has no servers of its own and sends no data outside Atlassian.

## What it stores

BatchShield keeps its data in Forge storage, inside the Atlassian site where it is installed:

- From each RMA request: the issue id and key, serial number, batch number, model, fault code, the evidence fields (installer certified, physical damage, warranty, repair type, software version, reported date), and a hash of the description. It does not store the description text, customer names, or email addresses.
- Evidence confirmations and repair outcomes, with the Atlassian account id of the person who recorded them and the time.
- Lots, the repair policy (including the account ids of the approver, investigation owner, and safety reviewer), investigations, routing proposals, and approvals (with the approver's account id).
- Setup progress and the app configuration.

Account ids are Atlassian identifiers. BatchShield does not store names, emails, or profile data.

## What it writes to Jira

Investigation and safety assessment issues, links between issues, internal comments (routing notes, evidence-request drafts, safety briefs), and, when an admin runs Provision, projects, custom fields, a request type, an intake form, a group, and a permission scheme.

## AI features

BatchShield uses models hosted by Atlassian (Forge LLM) to read a serial number written in a request description, to word evidence-request drafts, and to summarise the safety brief. The request text sent for this stays on Atlassian's platform. Decisions and numbers are computed by rules, never by a model.

## Who can see what

Every screen, agent action, and MCP tool runs as the signed-in user and shows only what that user can open in Jira.

## Retention and deletion

Data stays in Forge storage until the app is uninstalled, when Atlassian deletes the app's storage for that site. Jira issues and comments BatchShield created stay in Jira and follow the site's own retention.

## Contact

Questions: darshanharihar2950@gmail.com

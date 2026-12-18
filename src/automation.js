import { automationLotStatus, issueKeyFromPayload } from './application/automation-status';
import { buildDeps } from './wiring';

// Automation invokes this as the app. There is no signed-in user to act as.
export async function lotStatus(payload) {
  try {
    return await automationLotStatus(issueKeyFromPayload(payload), buildDeps());
  } catch (error) {
    const message = error instanceof Error && error.message
      ? error.message
      : 'BatchShield could not read the lot status.';
    return { errors: [{ message }] };
  }
}

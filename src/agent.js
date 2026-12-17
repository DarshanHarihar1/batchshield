import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

// Rovo action. Issue key and caller come from Forge context, never from the
// model-supplied inputs. `note` is optional extra text only.
export async function spikeNote(payload, context) {
  const issueKey = payload?.context?.jira?.issueKey;
  if (!issueKey) {
    console.log('spikeNote: no issue in context');
    return { ok: false, error: 'No issue in context' };
  }

  const at = new Date().toISOString();
  let previous = 'none';
  try {
    const lastNote = await kvs.get('spike:last-note');
    if (lastNote !== undefined && lastNote !== null) {
      previous = typeof lastNote === 'string' ? lastNote : JSON.stringify(lastNote);
    }
  } catch (error) {
    console.log('spikeNote: kvs read failed', error);
    return { ok: false, error: errorText(error) };
  }

  let text = `BatchShield spike S1a note. caller=${context?.accountId} at=${at}. previous=${previous}.`;
  if (typeof payload?.note === 'string' && payload.note.length > 0) {
    text += ` ${payload.note}`;
  }

  try {
    // asUser posts the service-desk comment as the person who invoked the action.
    // public:false makes it an internal (agent-only) note.
    const response = await api.asUser().requestJira(
      route`/rest/servicedeskapi/request/${issueKey}/comment`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ body: text, public: false }),
      },
    );

    if (response.status < 200 || response.status >= 300) {
      const body = await response.text();
      console.log('spikeNote: non-2xx', response.status, body);
      return { ok: false, status: response.status, body };
    }

    const data = await response.json();
    const commentId = data.id;
    await kvs.set('spike:last-note', { commentId, at });
    console.log('spikeNote: stored', { commentId, at, public: data.public });
    return {
      ok: true,
      commentId,
      author: {
        displayName: data.author?.displayName,
        accountId: data.author?.accountId,
      },
      public: data.public,
    };
  } catch (error) {
    console.log('spikeNote: request failed', error);
    return { ok: false, error: errorText(error) };
  }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

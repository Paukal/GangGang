import { usesDeliveryKeys, openDelivery } from '../chat/delivery.crypto';
import { deliveryVault } from '../chat/delivery-vault';
import { environment } from '../../../environments/environment';
import { containsChatKey } from '../chat/encrypted-text';
import { openMessage, type Binding, type Identity, type PublicKeys } from '../chat/sealed.crypto';
import {
  previewEnabled,
  previewSession,
  previewStorage,
  pushPausedKey,
  showPreviewText,
  type PreviewSession,
} from '../../core/preview-settings';

export interface PreviewRequest {
  user: string;
  message: string;
  token: string;
}

interface Version<T> {
  value: T;
  print: string;
  retired?: number;
}

interface State {
  session?: PreviewSession;
  enabled: boolean;
  own?: Version<Identity>;
  peer?: Version<PublicKeys>;
  generation?: number;
}

interface Row extends Binding {
  id: string;
  sealed: string;
  version: number;
}

async function device(user: string, peer?: string): Promise<State> {
  return previewStorage('readonly', (store) => {
    const session = store.get(previewSession);
    const enabled = store.get(previewEnabled(user));
    const paused = store.get(pushPausedKey(user));
    const generation = store.get(['generation', user]);
    const identity = store.get(['identity', user]);
    const pin = peer && store.get(['peer', user, peer]);
    return () => ({
      session: session.result,
      enabled: paused.result === undefined && showPreviewText(enabled.result),
      generation: generation.result,
      own: identity.result?.[0],
      peer: pin && pin.result?.[0],
    });
  });
}

async function lookup(token: string): Promise<Row | null> {
  const endpoint = new URL('/functions/v1/push-action?preview=1', environment.supabaseUrl);
  const response = await fetch(endpoint, {
    method: 'POST',
    body: token,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(2400),
  });
  return response.ok ? response.json() : null;
}

function allowed(state: State, user: string) {
  return state.enabled && state.session?.user === user && state.session.expires > Date.now();
}

// A missing pin, stale session, rotated identity or corrupt envelope must
// leave the server-supplied generic body in place. Never learn trust on push.
export async function readPreview(
  { user, message, token }: PreviewRequest,
  read = device,
  get = lookup,
): Promise<string | null> {
  try {
    const before = await read(user);
    if (!allowed(before, user)) return null;
    const row = await get(token);
    if (
      !row ||
      row.id !== message ||
      !row.sender_id ||
      row.sender_id === user ||
      !row.client_id ||
      !row.channel_id
    )
      return null;
    const keys = await read(user, row.sender_id);
    if (
      !allowed(keys, user) ||
      keys.generation !== before.generation ||
      !keys.own?.print ||
      !keys.peer?.print ||
      keys.own.retired ||
      keys.peer.retired
    )
      return null;
    const content = (await (usesDeliveryKeys(row.sealed)
      ? openDelivery(keys.own.value, user, keys.peer.value, row, row.sealed, deliveryVault)
      : openMessage(keys.own.value, user, keys.peer.value, row, row.sealed))) as {
      text?: string;
      version?: number;
    };
    if (
      (content.version ?? 0) !== row.version ||
      typeof content.text !== 'string' ||
      !content.text.trim() ||
      containsChatKey(content.text)
    )
      return null;
    const now = await read(user, row.sender_id);
    if (
      !allowed(now, user) ||
      now.generation !== before.generation ||
      now.own?.print !== keys.own.print ||
      now.peer?.print !== keys.peer.print
    )
      return null;
    return Array.from(content.text.replace(/\s+/gu, ' ').trim()).slice(0, 160).join('');
  } catch {
    return null;
  }
}

// chat_enqueue_push keeps up to five lines, truncated to 650 characters.
// Only substitute the final complete placeholder. A body at the cutoff can
// end with a different sender's complete line, so leave it generic too.
export function previewBody(original: string, snippet: string): string | null {
  // A direct-chat delivery never stores a prior line or a sender prefix.
  // sw.js calls this only after opening the ticketed message locally.
  if (original === 'Open the private chat to view the message.') return snippet;
  const marker = 'Encrypted message';
  if (!original || Array.from(original).length >= 650) return null;
  if (original !== marker && !original.endsWith('\n' + marker) && !original.endsWith(': ' + marker))
    return null;
  return original.slice(0, -marker.length) + snippet;
}

// Forget, opt-out or sign-out can also race the browser displaying the alert.
export async function previewStillAllowed(user: string): Promise<boolean> {
  try {
    const state = await device(user);
    return allowed(state, user) && !!state.own?.print && !state.own.retired;
  } catch {
    return false;
  }
}

export { activePushSession } from '../../core/preview-settings';

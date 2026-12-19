// Network servers for calls (WebRTC "ICE servers"). Calls go phone-to-phone; when two networks
// can't reach each other directly (often mobile data), Cloudflare's TURN relay carries the call.
// The relay needs credentials made with a secret key, so they are handed out here, to signed-in
// active club members only. Two relays are supported; set the secrets of one (Supabase → Edge
// Functions → Secrets). Without any, only STUN is returned (calls still work on most networks).
//   Cloudflare: CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN
//   Metered:    METERED_USERNAME, METERED_CREDENTIAL (a TURN credential's username and password;
//               METERED_TURN_HOST only if its snippet shows a host other than global.relay.metered.ca)
//               or METERED_DOMAIN (e.g. ganggang.metered.live) + METERED_API_KEY
import { HttpError, handler, json } from '../_shared/http.ts';
import { adminClient, requireUser } from '../_shared/supabase.ts';

type IceServer = { urls: string | string[]; username?: string; credential?: string };

const STUN: IceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
/** Credentials last a day; the app asks again for each call. */
const TTL = 24 * 3600;

async function cloudflare(keyId: string, token: string): Promise<IceServer[]> {
  const res = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TTL }),
    },
  );
  if (!res.ok) throw new Error(`Cloudflare TURN ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { iceServers?: IceServer | IceServer[] };
  const list = Array.isArray(body.iceServers) ? body.iceServers : body.iceServers ? [body.iceServers] : [];
  // Port 53 is blocked by many browsers and networks: leave those addresses out.
  return list
    .map((s) => ({
      ...s,
      urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)),
    }))
    .filter((s) => s.urls.length);
}

/** Metered.ca: its API returns a ready ICE servers list. */
async function metered(domain: string, apiKey: string): Promise<IceServer[]> {
  const host = domain.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const res = await fetch(
    `https://${host}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`,
  );
  if (!res.ok) throw new Error(`Metered TURN ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const list = (await res.json()) as IceServer[];
  return Array.isArray(list) ? list.filter((s) => s?.urls) : [];
}

/** Metered with a fixed TURN credential (the RTCConfiguration snippet on its TURN page). */
function meteredStatic(username: string, credential: string, host: string): IceServer[] {
  return [
    { urls: `stun:stun.relay.metered.ca:80` },
    {
      urls: [
        `turn:${host}:80`,
        `turn:${host}:80?transport=tcp`,
        `turn:${host}:443`,
        `turns:${host}:443?transport=tcp`,
      ],
      username,
      credential,
    },
  ];
}

/** The relay that has its secrets set, or null. */
function relay(): (() => Promise<IceServer[]>) | null {
  const keyId = Deno.env.get('CLOUDFLARE_TURN_KEY_ID');
  const token = Deno.env.get('CLOUDFLARE_TURN_API_TOKEN');
  if (keyId && token) return () => cloudflare(keyId, token);
  const user = Deno.env.get('METERED_USERNAME');
  const pass = Deno.env.get('METERED_CREDENTIAL');
  if (user && pass) {
    const host = Deno.env.get('METERED_TURN_HOST') || 'global.relay.metered.ca';
    return () => Promise.resolve(meteredStatic(user, pass, host));
  }
  const domain = Deno.env.get('METERED_DOMAIN');
  const apiKey = Deno.env.get('METERED_API_KEY');
  if (domain && apiKey) return () => metered(domain, apiKey);
  return null;
}

Deno.serve(
  handler(async (req) => {
    const admin = adminClient();
    const user = await requireUser(req, admin);
    const { count } = await admin
      .from('club_members')
      .select('user_id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('status', 'active');
    if (!count) throw new HttpError(403, 'forbidden', 'Only active members can call');

    const get = relay();
    if (!get) return json({ iceServers: STUN, relay: false });
    try {
      return json({ iceServers: [...STUN, ...(await get())], relay: true });
    } catch (e) {
      // A relay outage shouldn't stop calls that can connect directly.
      console.error(e);
      return json({ iceServers: STUN, relay: false });
    }
  }),
);

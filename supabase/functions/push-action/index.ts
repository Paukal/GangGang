// push-action: runs a button pressed on a notification (Going / Can't go, 👍 / Mark read).
//
// The service worker calls this with a plain GET (Angular's "sendRequest"), so there is no
// user JWT: the token in ?t= is the permission. It was made for one person, one button and
// one target when the push was sent, only its hash is stored, and it expires after 7 days.
// The database runs the member's own function as that member, with the usual checks.
// Deployed with verify_jwt = false (see supabase/config.jsonc).
import { corsHeaders } from '../_shared/http.ts';
import { adminClient } from '../_shared/supabase.ts';

const headers = { ...corsHeaders, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'GET' && req.method !== 'POST') {
    return reply(405, { error: { code: 'method_not_allowed', message: 'Use GET' } });
  }
  if (req.method === 'POST' && new URL(req.url).searchParams.has('preview')) {
    // POST body only. Do not put even this short-lived capability in URL logs.
    try {
      const token = await req.text();
      if (!/^[0-9a-f]{48}[.][0-9a-f-]{36}$/.test(token)) return reply(400, null);
      const { data, error } = await adminClient().rpc('claim_chat_preview', { p_token: token });
      return data && !error ? reply(200, data) : reply(404, null);
    } catch {
      return reply(500, null);
    }
  }
  const token = new URL(req.url).searchParams.get('t') ?? '';
  if (!/^[0-9a-f]{48}$/.test(token)) {
    return reply(400, { error: { code: 'bad_token', message: 'Missing or malformed token' } });
  }
  try {
    const { data, error } = await adminClient().rpc('run_push_action', { p_token: token });
    if (error) {
      // Expired button, deleted message, cancelled event…: nothing to do.
      const status = error.code === 'P0001' || error.code === '42501' ? 409 : 500;
      if (status === 500) console.error(error);
      return reply(status, { error: { code: error.code, message: error.message } });
    }
    return reply(200, data);
  } catch (e) {
    console.error(e);
    return reply(500, { error: { code: 'internal', message: 'Unexpected error' } });
  }
});

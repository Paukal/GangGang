// invite-member: admin-only. Invites a new member by email, re-sends a pending
// invitation, or re-activates a former member.
//
// POST { action: 'invite', email, firstName?, lastName? }
// POST { action: 'resend', userId }
import { handler, HttpError, json } from '../_shared/http.ts';
import { adminClient, appUrl, requireAdminClub, requireUser } from '../_shared/supabase.ts';

type Body =
  | { action: 'invite'; email: string; firstName?: string; lastName?: string }
  | { action: 'resend'; userId: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

Deno.serve(
  handler(async (req) => {
    const admin = adminClient();
    const caller = await requireUser(req, admin);
    const clubId = await requireAdminClub(admin, caller.id);
    const body = (await req.json().catch(() => null)) as Body | null;
    const redirectTo = `${appUrl()}/auth/set-password`;

    if (body?.action === 'resend') {
      const { data: member } = await admin
        .from('club_members')
        .select('status, profiles!club_members_user_id_fkey(email)')
        .eq('club_id', clubId)
        .eq('user_id', body.userId)
        .maybeSingle();
      if (!member || member.status !== 'invited') {
        throw new HttpError(404, 'not_found', 'No pending invitation for this member');
      }
      const email = (member.profiles as unknown as { email: string }).email;
      // The auth user already exists, so a recovery link lets them set a password.
      const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw new HttpError(502, 'email_failed', error.message);
      return json({ status: 'resent' });
    }

    if (body?.action !== 'invite') throw new HttpError(400, 'bad_request', 'Unknown action');

    const email = body.email?.trim().toLowerCase();
    if (!email || !EMAIL_RE.test(email)) throw new HttpError(400, 'bad_request', 'Valid email required');
    const firstName = (body.firstName ?? '').trim().slice(0, 60);
    const lastName = (body.lastName ?? '').trim().slice(0, 60);

    const { data: existing } = await admin.from('profiles').select('id').ilike('email', email).maybeSingle();

    if (existing) {
      const { data: membership } = await admin
        .from('club_members')
        .select('status')
        .eq('club_id', clubId)
        .eq('user_id', existing.id)
        .maybeSingle();
      if (membership && membership.status !== 'former') {
        throw new HttpError(409, 'already_member', `This person is already ${membership.status}`);
      }
      // Existing account (e.g. former member): re-activate without a new invite.
      const { error } = await admin.from('club_members').upsert(
        { club_id: clubId, user_id: existing.id, status: 'active', role: 'member', invited_by: caller.id },
        { onConflict: 'club_id,user_id' },
      );
      if (error) throw error;
      return json({ status: 'reactivated', userId: existing.id });
    }

    const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { first_name: firstName, last_name: lastName },
      redirectTo,
    });
    if (inviteError || !invited.user) {
      throw new HttpError(502, 'invite_failed', inviteError?.message ?? 'Invite failed');
    }

    // Profile row is created by the auth.users trigger.
    const { error: memberError } = await admin.from('club_members').insert({
      club_id: clubId,
      user_id: invited.user.id,
      status: 'invited',
      role: 'member',
      invited_by: caller.id,
    });
    if (memberError) throw memberError;

    return json({ status: 'invited', userId: invited.user.id }, 201);
  }),
);

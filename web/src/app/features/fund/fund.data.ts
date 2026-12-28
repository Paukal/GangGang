import { DestroyRef, Injectable, inject } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type FundSettings = Pick<
  Tables<'fund_settings'>,
  'iban' | 'recipient' | 'monthly_cents' | 'updated_at'
>;
export type FundEntry = Omit<Tables<'fund_entries'>, 'kind' | 'status'> & {
  kind: 'contribution' | 'expense';
  status: 'pending' | 'confirmed' | 'rejected';
};

export interface FundSnapshot {
  paid_in_cents: number;
  spent_cents: number;
  pending_cents: number;
  month_entries: FundEntry[];
}

export interface FundSession {
  readonly userId?: string;
  current(): boolean;
  authorization(): string;
}

export const FUND_PAGE_SIZE = 50;
type EntryCursor = Pick<FundEntry, 'id' | 'created_at'>;

const BUCKET = 'fund-receipts';

/** "€12.50", "€10" */
export function money(cents: number): string {
  const whole = cents % 100 === 0;
  return (
    '€' +
    (cents / 100).toLocaleString('en-GB', {
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2,
    })
  );
}

/** "12.5" or "12,50" → 1250; null when it isn't an amount. */
export function parseMoney(text: string): number | null {
  const t = text.trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const cents = Math.round(Number(t) * 100);
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 10_000_000 ? cents : null;
}

/** "LT12 1000 0111 0100 1000" */
export function formatIban(iban: string): string {
  return iban.replace(/(.{4})/g, '$1 ').trim();
}

/** Club fund ledger: settings, entries and receipts (writes go through RPCs). */
@Injectable({ providedIn: 'root' })
export class FundData {
  private readonly supabase = inject(SUPABASE);

  private readonly auth = inject(AuthService);

  session(lifecycle: DestroyRef): FundSession {
    const generation = this.auth.generation();
    const user = this.auth.user()?.id;
    const current = () =>
      !!user &&
      !lifecycle.destroyed &&
      generation === this.auth.generation() &&
      user === this.auth.user()?.id;
    return {
      userId: user,
      current,
      authorization: () => {
        const session = this.auth.session();
        if (!current() || !session || session.user.id !== user) throw new Error('Session changed');
        return 'Bearer ' + session.access_token;
      },
    };
  }

  async settings(clubId: string, session: FundSession): Promise<FundSettings | null> {
    const { data, error } = await this.supabase
      .from('fund_settings')
      .select('iban, recipient, monthly_cents, updated_at')
      .eq('club_id', clubId)
      .setHeader('Authorization', session.authorization())
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async entries(clubId: string, session: FundSession, before?: EntryCursor): Promise<FundEntry[]> {
    let query = this.supabase
      .from('fund_entries')
      .select('*')
      .eq('club_id', clubId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(FUND_PAGE_SIZE)
      .setHeader('Authorization', session.authorization());
    if (before) {
      query = query.or(
        `created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`,
      );
    }
    const { data, error } = await query;
    if (error) throw error;
    return (data ?? []) as FundEntry[];
  }

  async snapshot(clubId: string, period: string, session: FundSession): Promise<FundSnapshot> {
    const { data, error } = await this.supabase
      .rpc('fund_snapshot', { p_club_id: clubId, p_period: period })
      .setHeader('Authorization', session.authorization());
    if (error) throw error;
    return data as unknown as FundSnapshot;
  }

  async saveSettings(
    clubId: string,
    iban: string,
    recipient: string,
    monthlyCents: number | null,
    expectedUpdatedAt: string | null,
    session: FundSession,
  ): Promise<void> {
    const { error } = await this.supabase
      .rpc('set_fund_settings', {
        p_club_id: clubId,
        p_iban: iban,
        p_recipient: recipient,
        p_monthly_cents: monthlyCents as number,
        p_expected_updated_at: expectedUpdatedAt as string,
      })
      .setHeader('Authorization', session.authorization());
    if (error) throw error;
  }

  async reportPayment(
    clubId: string,
    cents: number,
    period: string,
    requestId: string,
    session: FundSession,
  ): Promise<void> {
    const { error } = await this.supabase
      .rpc('report_fund_payment', {
        p_club_id: clubId,
        p_amount_cents: cents,
        p_period: period,
        p_note: '',
        p_request_id: requestId,
      })
      .setHeader('Authorization', session.authorization());
    if (error) throw error;
  }

  async review(entryId: string, confirm: boolean, session: FundSession): Promise<void> {
    const { error } = await this.supabase
      .rpc('review_fund_entry', {
        p_entry_id: entryId,
        p_confirm: confirm,
      })
      .setHeader('Authorization', session.authorization());
    if (error) throw error;
  }

  async add(
    clubId: string,
    entry: {
      kind: 'contribution' | 'expense';
      userId: string | null;
      cents: number;
      period: string | null;
      note: string;
      receiptPath: string | null;
    },
    requestId: string,
    session: FundSession,
  ): Promise<void> {
    const { error } = await this.supabase
      .rpc('add_fund_entry', {
        p_club_id: clubId,
        p_kind: entry.kind,
        p_user_id: entry.userId as string,
        p_amount_cents: entry.cents,
        p_period: entry.period as string,
        p_note: entry.note,
        p_receipt_path: entry.receiptPath as string,
        p_request_id: requestId,
      })
      .setHeader('Authorization', session.authorization());
    if (error) throw error;
  }

  async remove(entryId: string, session: FundSession): Promise<void> {
    const { error } = await this.supabase
      .rpc('delete_fund_entry', { p_entry_id: entryId })
      .setHeader('Authorization', session.authorization());
    if (error) throw error;
  }

  async uploadReceipt(path: string, blob: Blob, session: FundSession): Promise<void> {
    const { error } = await this.supabase.storage.from(BUCKET).upload(path, blob, {
      contentType: blob.type,
      headers: { Authorization: session.authorization() },
    });
    // The request journal allocates a unique, stable path for these exact file bytes.
    // A prior upload can have completed even if its acknowledgement was lost.
    if (
      error &&
      !(
        'statusCode' in error &&
        ['Duplicate', 'ResourceAlreadyExists', '409'].includes(String(error.statusCode))
      )
    )
      throw error;
  }

  async receiptUrl(path: string, session: FundSession): Promise<string | null> {
    const { data, error } = await this.supabase.storage
      .from(BUCKET)
      .setHeader('Authorization', session.authorization())
      .createSignedUrl(path, 60);
    if (error) throw error;
    return data?.signedUrl ?? null;
  }
}

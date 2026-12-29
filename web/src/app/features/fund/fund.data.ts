import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type FundSettings = Pick<
  Tables<'fund_settings'>,
  'iban' | 'recipient' | 'monthly_cents' | 'pay_link' | 'rules'
>;
export type FundEntry = Omit<Tables<'fund_entries'>, 'kind' | 'status'> & {
  kind: 'contribution' | 'expense';
  status: 'pending' | 'confirmed' | 'rejected';
};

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
  return cents > 0 ? cents : null;
}

/** A member's row in the admin-only fund list. */
export interface FundMemberRow {
  user_id: string;
  starter_fee_cents: number | null;
  paid_cents: number;
  adjustment_cents: number;
  last_paid_at: string | null;
  link_opened_at: string | null;
}

/** "-3", "−3,50", "4.20" → signed cents; "" → 0; null when it doesn't look like money. */
export function parseSignedMoney(text: string): number | null {
  const t = text.trim().replace(/\s|€/g, '').replace('−', '-').replace(',', '.');
  if (!t) return 0;
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/** "LT12 1000 0111 0100 1000" */
export function formatIban(iban: string): string {
  return iban.replace(/(.{4})/g, '$1 ').trim();
}

/** Club fund ledger: settings, entries and receipts (writes go through RPCs). */
@Injectable({ providedIn: 'root' })
export class FundData {
  private readonly supabase = inject(SUPABASE);

  async settings(clubId: string): Promise<FundSettings | null> {
    const { data, error } = await this.supabase
      .from('fund_settings')
      .select('iban, recipient, monthly_cents, pay_link, rules')
      .eq('club_id', clubId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async entries(clubId: string): Promise<FundEntry[]> {
    const { data, error } = await this.supabase
      .from('fund_entries')
      .select('*')
      .eq('club_id', clubId)
      .order('created_at', { ascending: false })
      .limit(1000);
    if (error) throw error;
    return (data ?? []) as FundEntry[];
  }

  async saveSettings(
    clubId: string,
    iban: string,
    recipient: string,
    monthlyCents: number | null,
  ): Promise<void> {
    const { error } = await this.supabase.rpc('set_fund_settings', {
      p_club_id: clubId,
      p_iban: iban,
      p_recipient: recipient,
      p_monthly_cents: monthlyCents as number,
    });
    if (error) throw error;
  }

  /** A bank payment link (e.g. a Swedbank money request) the fund page opens; null removes it. */
  async savePayLink(clubId: string, link: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_fund_pay_link', {
      p_club_id: clubId,
      p_link: link as string,
    });
    if (error) throw error;
  }

  /** The fund rules shown on the fund page (one per line); null removes them. */
  async saveRules(clubId: string, rules: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_fund_rules', {
      p_club_id: clubId,
      p_rules: rules as string,
    });
    if (error) throw error;
  }

  /** Admin: every member with their starter's fee, confirmed payments and correction. */
  async memberSummary(clubId: string): Promise<FundMemberRow[]> {
    const { data, error } = await this.supabase.rpc('fund_member_summary', { p_club_id: clubId });
    if (error) throw error;
    return (data ?? []).map((r) => ({ ...r, paid_cents: Number(r.paid_cents) }));
  }

  async setMember(
    clubId: string,
    userId: string,
    starterFeeCents: number | null,
    adjustmentCents: number,
  ): Promise<void> {
    const { error } = await this.supabase.rpc('set_fund_member', {
      p_club_id: clubId,
      p_user_id: userId,
      p_starter_fee_cents: starterFeeCents as number,
      p_adjustment_cents: adjustmentCents,
    });
    if (error) throw error;
  }

  /** Remembered only as a reminder hint for admins; never counted as money. */
  async linkOpened(clubId: string): Promise<void> {
    const { error } = await this.supabase.rpc('fund_link_opened', { p_club_id: clubId });
    if (error) throw error;
  }

  async reportPayment(clubId: string, cents: number, period: string, note: string): Promise<void> {
    const { error } = await this.supabase.rpc('report_fund_payment', {
      p_club_id: clubId,
      p_amount_cents: cents,
      p_period: period,
      p_note: note,
    });
    if (error) throw error;
  }

  async review(entryId: string, confirm: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('review_fund_entry', {
      p_entry_id: entryId,
      p_confirm: confirm,
    });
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
  ): Promise<void> {
    const { error } = await this.supabase.rpc('add_fund_entry', {
      p_club_id: clubId,
      p_kind: entry.kind,
      p_user_id: entry.userId as string,
      p_amount_cents: entry.cents,
      p_period: entry.period as string,
      p_note: entry.note,
      p_receipt_path: entry.receiptPath as string,
    });
    if (error) throw error;
  }

  async remove(entryId: string): Promise<void> {
    const { data, error } = await this.supabase.rpc('delete_fund_entry', { p_entry_id: entryId });
    if (error) throw error;
    if (data) await this.supabase.storage.from(BUCKET).remove([data]);
  }

  async uploadReceipt(clubId: string, blob: Blob, ext: string): Promise<string> {
    const path = `${clubId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await this.supabase.storage
      .from(BUCKET)
      .upload(path, blob, { contentType: blob.type });
    if (error) throw error;
    return path;
  }

  async removeReceipt(path: string): Promise<void> {
    await this.supabase.storage.from(BUCKET).remove([path]);
  }

  async receiptUrl(path: string): Promise<string | null> {
    const { data } = await this.supabase.storage.from(BUCKET).createSignedUrl(path, 3600);
    return data?.signedUrl ?? null;
  }
}

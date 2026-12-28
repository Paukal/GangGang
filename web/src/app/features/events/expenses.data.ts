import { inject, Injectable } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Expense, Settlement } from './expenses.model';

/** Event expenses and payments back (reads directly, writes through RPCs). */
@Injectable({ providedIn: 'root' })
export class ExpensesData {
  private readonly supabase = inject(SUPABASE);

  async load(eventId: string): Promise<{ expenses: Expense[]; settlements: Settlement[] }> {
    const [ex, st] = await Promise.all([
      this.supabase
        .from('event_expenses')
        .select(
          'id, title, amount_cents, paid_by, created_by, created_at, shares:event_expense_shares(user_id, amount_cents)',
        )
        .eq('event_id', eventId)
        .order('created_at'),
      this.supabase
        .from('event_settlements')
        .select('id, from_user, to_user, amount_cents, created_by, created_at')
        .eq('event_id', eventId)
        .order('created_at'),
    ]);
    if (ex.error) throw ex.error;
    if (st.error) throw st.error;
    return { expenses: ex.data, settlements: st.data };
  }

  /** Add (expenseId null) or change an expense; the shares must add up to the amount. */
  async save(
    eventId: string,
    expenseId: string | null,
    title: string,
    amountCents: number,
    paidBy: string,
    shares: ReadonlyMap<string, number>,
  ): Promise<string> {
    const { data, error } = await this.supabase.rpc('save_event_expense', {
      p_event_id: eventId,
      p_expense_id: expenseId as string,
      p_title: title,
      p_amount_cents: amountCents,
      p_paid_by: paidBy,
      p_shares: [...shares].map(([user_id, cents]) => ({ user_id, cents })),
    });
    if (error) throw error;
    return data;
  }

  async remove(expenseId: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_event_expense', {
      p_expense_id: expenseId,
    });
    if (error) throw error;
  }

  async settle(eventId: string, from: string, to: string, cents: number): Promise<void> {
    const { error } = await this.supabase.rpc('record_event_settlement', {
      p_event_id: eventId,
      p_from: from,
      p_to: to,
      p_amount_cents: cents,
    });
    if (error) throw error;
  }

  async unsettle(settlementId: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_event_settlement', {
      p_settlement_id: settlementId,
    });
    if (error) throw error;
  }
}

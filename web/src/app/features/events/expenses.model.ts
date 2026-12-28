/** Event expenses (split the bill): pure money maths, all in euro cents. */

export interface ExpenseShare {
  user_id: string;
  amount_cents: number;
}

export interface Expense {
  id: string;
  title: string;
  amount_cents: number;
  paid_by: string;
  created_by: string | null;
  created_at: string;
  shares: ExpenseShare[];
}

/** `from_user` paid `to_user` back. */
export interface Settlement {
  id: string;
  from_user: string;
  to_user: string;
  amount_cents: number;
  created_by: string | null;
  created_at: string;
}

export interface Transfer {
  from: string;
  to: string;
  cents: number;
}

/** Split a total equally; leftover cents go to the first people, so it always adds up. */
export function splitEqually(total: number, ids: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  const base = Math.floor(total / ids.length);
  const extra = total - base * ids.length;
  ids.forEach((id, i) => out.set(id, base + (i < extra ? 1 : 0)));
  return out;
}

/** Per person: positive = others owe them, negative = they owe. Paying back counts too. */
export function balances(
  expenses: readonly Expense[],
  settlements: readonly Settlement[],
): Map<string, number> {
  const out = new Map<string, number>();
  const add = (id: string, cents: number) => out.set(id, (out.get(id) ?? 0) + cents);
  for (const e of expenses) {
    add(e.paid_by, e.amount_cents);
    for (const s of e.shares) add(s.user_id, -s.amount_cents);
  }
  for (const s of settlements) {
    add(s.from_user, s.amount_cents);
    add(s.to_user, -s.amount_cents);
  }
  return out;
}

/** The fewest-ish payments to settle everyone up (biggest debtor pays biggest creditor first). */
export function settleUp(bal: ReadonlyMap<string, number>): Transfer[] {
  const owed = [...bal].filter(([, c]) => c > 0).map(([id, c]) => ({ id, c }));
  const owing = [...bal].filter(([, c]) => c < 0).map(([id, c]) => ({ id, c: -c }));
  const byBig = (a: { id: string; c: number }, b: { id: string; c: number }) =>
    b.c - a.c || a.id.localeCompare(b.id);
  owed.sort(byBig);
  owing.sort(byBig);
  const out: Transfer[] = [];
  let i = 0;
  let j = 0;
  while (i < owing.length && j < owed.length) {
    const cents = Math.min(owing[i].c, owed[j].c);
    if (cents > 0) out.push({ from: owing[i].id, to: owed[j].id, cents });
    owing[i].c -= cents;
    owed[j].c -= cents;
    if (owing[i].c === 0) i++;
    if (owed[j].c === 0) j++;
  }
  return out;
}

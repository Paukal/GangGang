import { balances, type Expense, settleUp, splitEqually } from './expenses.model';

const expense = (paid_by: string, shares: Record<string, number>): Expense => ({
  id: paid_by + Object.keys(shares).join(''),
  title: 'x',
  amount_cents: Object.values(shares).reduce((a, b) => a + b, 0),
  paid_by,
  created_by: paid_by,
  created_at: '',
  shares: Object.entries(shares).map(([user_id, amount_cents]) => ({ user_id, amount_cents })),
});

describe('expenses model', () => {
  it('splits equally and the cents always add up', () => {
    const split = splitEqually(1000, ['a', 'b', 'c']);
    expect([...split.values()]).toEqual([334, 333, 333]);
    expect(splitEqually(500, [])).toEqual(new Map());
  });

  it('works out balances, counting payments back', () => {
    const bal = balances(
      [expense('bob', { ann: 1000, bob: 1000, cat: 1000 })],
      [
        {
          id: 's',
          from_user: 'cat',
          to_user: 'bob',
          amount_cents: 1000,
          created_by: 'cat',
          created_at: '',
        },
      ],
    );
    expect(bal.get('bob')).toBe(1000);
    expect(bal.get('ann')).toBe(-1000);
    expect(bal.get('cat')).toBe(0);
  });

  it('settles up with few payments', () => {
    const bal = balances(
      [expense('bob', { ann: 1500, bob: 1500, cat: 1500 }), expense('ann', { cat: 600, bob: 600 })],
      [],
    );
    expect(bal.get('bob')).toBe(2400);
    expect(bal.get('ann')).toBe(-300);
    expect(bal.get('cat')).toBe(-2100);
    expect(settleUp(bal)).toEqual([
      { from: 'cat', to: 'bob', cents: 2100 },
      { from: 'ann', to: 'bob', cents: 300 },
    ]);
  });

  it('has nothing to settle when everyone is square', () => {
    expect(settleUp(new Map([['a', 0]]))).toEqual([]);
  });
});

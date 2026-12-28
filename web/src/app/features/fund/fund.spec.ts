import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { of, Subject } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { SUPABASE } from '../../core/supabase';
import { MembersData } from '../members/members.data';
import { FundData } from './fund.data';
import { FundEntryDialog } from './fund-entry.dialog';
import { FundPage } from './fund.page';
import { recoverFundRequest } from './fund-recovery';
import { reserveFundRequest, separateFundRequest } from './fund-request';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setupDialog() {
  const process = Reflect.get(globalThis, 'process');
  vi.stubGlobal('crypto', process.getBuiltinModule('node:crypto').webcrypto);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn().mockResolvedValue({ width: 10, height: 10, close: vi.fn() }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type) =>
    callback(new Blob(['receipt'], { type })),
  );
  const closed = new Subject<void>();
  const ref = { beforeClosed: () => closed, close: vi.fn(), disableClose: false };
  const upload = vi.fn().mockResolvedValue({ error: null });
  const storage = vi.fn(() => ({ upload }));
  const submit = vi.fn().mockResolvedValue({ error: null });
  const rpc = vi.fn((_name: string, _args: unknown) => ({ setHeader: submit }));
  const user = signal({ id: 'alice' });
  const generation = signal(1);
  const notify = { success: vi.fn(), error: vi.fn() };
  const choose = vi.fn().mockReturnValue(of('retry'));
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MAT_DIALOG_DATA,
        useValue: { clubId: 'club', kind: 'expense', months: [], members: [], monthlyCents: null },
      },
      { provide: MatDialogRef, useValue: ref },
      { provide: NotifyService, useValue: notify },
      {
        provide: AuthService,
        useValue: {
          user,
          generation,
          session: () => ({
            user: user(),
            access_token: user().id + '-token',
          }),
        },
      },
      { provide: SUPABASE, useValue: { rpc, storage: { from: storage } } },
    ],
  });
  TestBed.overrideComponent(FundEntryDialog, {
    add: {
      providers: [{ provide: MatDialog, useValue: { open: () => ({ afterClosed: choose }) } }],
    },
  });
  const open = () => {
    const fixture = TestBed.createComponent(FundEntryDialog);
    const dialog = fixture.componentInstance;
    dialog['form'].patchValue({ amount: '12.50', note: 'Receipts' });
    dialog['receipt'].set(new File(['receipt'], 'receipt.jpg', { type: 'image/jpeg' }));
    return { fixture, dialog };
  };
  return {
    ...open(),
    open,
    closed,
    ref,
    upload,
    storage,
    submit,
    rpc,
    user,
    generation,
    notify,
    choose,
  };
}

it('retries the same expense and receipt after reopening a form with an unknown save outcome', async () => {
  const { dialog, fixture, open, upload, rpc, submit, storage, ref, notify, choose } =
    setupDialog();
  submit.mockRejectedValueOnce(new Error('Lost acknowledgement'));
  await dialog['save']();
  fixture.destroy();
  await open().dialog['save']();

  expect(upload).toHaveBeenCalledOnce();
  expect(storage).toHaveBeenCalledOnce();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
  expect(rpc.mock.calls[0]).toEqual([
    'add_fund_entry',
    expect.objectContaining({
      p_request_id: expect.any(String),
      p_receipt_path: upload.mock.calls[0][0],
    }),
  ]);
  expect(submit).toHaveBeenCalledWith('Authorization', 'Bearer alice-token');
  expect(ref.close).toHaveBeenCalledOnce();
  expect(notify.error).toHaveBeenCalledOnce();
  expect(choose).toHaveBeenCalledOnce();
  expect(notify.success).toHaveBeenCalledWith(
    'Earlier save reconciled. Check the ledger for its current status.',
  );
});

it.each(['dialog closes', 'account switches'])(
  'stops after a pending upload when %s',
  async (cause) => {
    const { dialog, closed, generation, user, upload, rpc, ref } = setupDialog();
    let finish!: (value: { error: null }) => void;
    upload.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const save = dialog['save']();
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());

    if (cause === 'dialog closes') closed.next();
    else {
      user.set({ id: 'bob' });
      generation.update((x) => x + 1);
    }
    finish({ error: null });
    await save;

    expect(rpc).not.toHaveBeenCalled();
    expect(ref.close).not.toHaveBeenCalled();
  },
);

function setupPage() {
  const snapshot = vi.fn().mockResolvedValue({
    paid_in_cents: 10000,
    spent_cents: 1000,
    pending_cents: 300,
    month_entries: [],
  });
  const current = signal(true);
  const settings = vi.fn().mockResolvedValue(null);
  const entries = vi.fn().mockResolvedValue([]);
  TestBed.configureTestingModule({
    providers: [
      {
        provide: FundData,
        useValue: {
          session: () => ({ current }),
          snapshot,
          settings,
          entries,
        },
      },
      {
        provide: ClubService,
        useValue: { clubId: () => 'club', isAdmin: () => false, membership: () => null },
      },
      { provide: MembersData, useValue: { list: async () => [] } },
      { provide: NotifyService, useValue: {} },
      { provide: MatDialog, useValue: {} },
    ],
  });
  const fixture = TestBed.createComponent(FundPage);
  return { page: fixture.componentInstance, current, settings, entries };
}

it('uses authoritative ledger totals separately from paginated history', async () => {
  const { page, entries } = setupPage();
  const recent = Array.from({ length: 50 }, (_, i) => ({
    id: 'expense-' + i,
    user_id: null,
    kind: 'expense',
    status: 'confirmed',
    created_at: '2026-12-26T00:00:00Z',
    note: 'Expense',
    amount_cents: 1,
  }));
  entries.mockResolvedValueOnce(recent).mockResolvedValueOnce([]);

  await page.load();

  expect(page['totals']()).toEqual({ paidIn: 10000, spent: 1000, pending: 300, balance: 9000 });
  expect(page['lines']()).toHaveLength(50);
  await page['loadMore']();
  expect(entries).toHaveBeenLastCalledWith('club', expect.anything(), recent.at(-1));
  expect(page['hasMore']()).toBe(false);
});

it('does not publish an in-flight fund read after the account changes', async () => {
  const { page, current, settings } = setupPage();
  let resolve!: (value: { iban: string }) => void;
  settings.mockReturnValueOnce(new Promise((done) => (resolve = done)));

  const load = page.load();
  current.set(false);
  resolve({ iban: 'old-account-value' });
  await load;

  expect(page['settings']()).toBeNull();
  expect(page['loaded']()).toBe(false);
});

it('pages from the latest completed refresh after overlapping requests', async () => {
  const { page, entries } = setupPage();
  const original = Array.from({ length: 50 }, (_, i) => ({ id: 'expense-' + i }));
  const updated = [{ id: 'inserted' }, ...original.slice(0, -1)];
  entries.mockResolvedValueOnce(original);
  await page.load();

  let finishEarlier!: (value: typeof original) => void;
  let finishLatest!: (value: typeof updated) => void;
  entries
    .mockReturnValueOnce(new Promise((resolve) => (finishEarlier = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finishLatest = resolve)));
  const firstRefresh = page.load();
  const recentRefresh = page.load();
  finishEarlier(original);
  await firstRefresh;

  expect(page['canLoadMore']()).toBe(false);
  await page['loadMore']();
  expect(entries).toHaveBeenCalledTimes(3);

  finishLatest(updated);
  await recentRefresh;
  expect(page['canLoadMore']()).toBe(true);
  entries.mockResolvedValueOnce(original.slice(-1));
  await page['loadMore']();
  expect(entries).toHaveBeenLastCalledWith('club', expect.anything(), updated.at(-1));
  expect(page['entries']()).toEqual([{ id: 'inserted' }, ...original]);
});

it('blocks pagination from a stale first page after refresh fails', async () => {
  const { page, entries } = setupPage();
  const original = Array.from({ length: 50 }, (_, i) => ({ id: 'expense-' + i }));
  entries.mockResolvedValueOnce(original).mockRejectedValueOnce(new Error('offline'));
  await page.load();
  await page.load();

  expect(page['error']()).toBe(true);
  expect(page['canLoadMore']()).toBe(false);
  await page['loadMore']();
  expect(entries).toHaveBeenCalledTimes(2);
});

it('refreshes the account number immediately before copying it', async () => {
  const { page, settings } = setupPage();
  page['settings'].set({
    iban: 'old',
    recipient: 'Member',
    monthly_cents: null,
    updated_at: 'old',
  });
  settings.mockResolvedValueOnce({
    iban: 'new',
    recipient: 'Member',
    monthly_cents: null,
    updated_at: 'new',
  });
  const copy = vi
    .spyOn(page as unknown as { copy: (text: string) => Promise<void> }, 'copy')
    .mockImplementation(async () => {});
  await page['copyDestination']('iban');

  expect(copy).toHaveBeenCalledWith('new');
});

it('leaves receipt cleanup to the server when an entry is deleted', async () => {
  const { storage, rpc, submit } = setupDialog();
  submit.mockResolvedValueOnce({ data: 'club/receipt.jpg', error: null });

  await TestBed.inject(FundData).remove('entry', {
    current: () => true,
    authorization: () => 'Bearer alice-token',
  });

  expect(rpc).toHaveBeenCalledWith('delete_fund_entry', { p_entry_id: 'entry' });
  expect(storage).not.toHaveBeenCalled();
});

it('does not upload or submit expenses if the retry journal is unavailable', async () => {
  const { dialog, upload, rpc, notify } = setupDialog();
  vi.stubGlobal('indexedDB', undefined);

  await dialog['save']();

  expect(upload).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
  expect(notify.error).toHaveBeenCalledWith(null, expect.stringContaining('retry information'));
});

it('uses a new request only after explicitly choosing a separate expense', async () => {
  const { dialog, fixture, open, upload, rpc, submit, choose } = setupDialog();
  submit.mockRejectedValueOnce(new Error('Lost acknowledgement'));
  await dialog['save']();
  fixture.destroy();
  choose.mockReturnValueOnce(of('separate'));
  await open().dialog['save']();

  expect(choose).toHaveBeenCalledOnce();
  expect(rpc.mock.calls[0][1]).not.toEqual(rpc.mock.calls[1][1]);
  expect(upload).toHaveBeenCalledTimes(2);
});

it('reuploads a definitively expired receipt without changing the request ID', async () => {
  const { dialog, upload, rpc, submit, choose } = setupDialog();
  submit.mockResolvedValueOnce({ error: { code: 'P7503' } });
  await dialog['save']();

  expect(choose).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(upload.mock.calls[0][0]).not.toBe(upload.mock.calls[1][0]);
  expect(rpc.mock.calls[1][1]).toEqual({
    ...(rpc.mock.calls[0][1] as object),
    p_receipt_path: upload.mock.calls[1][0],
  });
});

it('keeps only one separate request when two tabs confirm against the same prior save', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  const key = ['fund-request', 'alice', 'same'];
  const initial = await reserveFundRequest(key, null, () => true);
  expect(initial).toHaveProperty('request');
  const id = (initial as { request: { id: string } }).request.id;
  const choices = await Promise.all([
    separateFundRequest(key, id, null, () => true),
    separateFundRequest(key, id, null, () => true),
  ]);
  expect(choices.filter(Boolean)).toHaveLength(1);
});

it('makes room after the member explicitly clears the reviewed retry records', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  await Promise.all(
    Array.from({ length: 128 }, (_, i) =>
      reserveFundRequest(['fund-request', 'alice', String(i)], null, () => true),
    ),
  );
  const key = ['fund-request', 'alice', 'new'];
  expect(await reserveFundRequest(key, null, () => true)).toHaveProperty('full');
  const open = vi.fn().mockReturnValue({ afterClosed: () => of(true) });
  const result = await recoverFundRequest(
    { open } as unknown as MatDialog,
    key,
    null,
    undefined,
    () => true,
  );
  expect(open).toHaveBeenCalledOnce();
  expect(result).toHaveProperty('request.id');
});

it('updates the suggested amount while preserving a manually entered amount', async () => {
  const { page, settings } = setupPage();
  const valid = { iban: 'fixture', recipient: 'Member', updated_at: 'version' };
  settings.mockResolvedValueOnce({ ...valid, monthly_cents: 500 });
  await page.load();
  expect(page['amountText']()).toBe('5');
  settings.mockResolvedValueOnce({ ...valid, monthly_cents: 800 });
  await page.load();
  expect(page['amountText']()).toBe('8');
  page['editAmount']('12');
  settings.mockResolvedValueOnce({ ...valid, monthly_cents: 900 });
  await page.load();
  expect(page['amountText']()).toBe('12');
});

it('checks a denied upload retry against the ledger before replacing a retired path', async () => {
  const { dialog, upload, rpc, submit, choose } = setupDialog();
  upload.mockRejectedValueOnce(new Error('Lost upload acknowledgement'));
  await dialog['save']();
  expect(rpc).not.toHaveBeenCalled();

  upload.mockResolvedValueOnce({ error: { status: 403 } });
  submit.mockResolvedValueOnce({ error: { code: 'P7503' } });
  await dialog['save']();

  expect(choose).toHaveBeenCalledOnce();
  expect(upload).toHaveBeenCalledTimes(3);
  expect(upload.mock.calls[0][0]).toBe(upload.mock.calls[1][0]);
  expect(upload.mock.calls[0][0]).not.toBe(upload.mock.calls[2][0]);
  expect(rpc.mock.calls[1][1]).toEqual({
    ...(rpc.mock.calls[0][1] as object),
    p_receipt_path: upload.mock.calls[2][0],
  });
});

it('never creates a new expense silently after another tab reconciles the earlier save', async () => {
  const { dialog, open, rpc, submit, choose } = setupDialog();
  submit.mockRejectedValueOnce(new Error('Lost acknowledgement'));
  await dialog['save']();
  await open().dialog['save']();
  expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);

  choose.mockReturnValueOnce(of(false));
  await dialog['save']();

  expect(choose).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledTimes(2);
});

it('reconciles an earlier expense without claiming a removed ledger row was created', async () => {
  const { dialog, rpc, submit, notify, choose } = setupDialog();
  const ledger = new Set<string>();
  let accepted: string;
  submit.mockImplementationOnce(async () => {
    accepted = (rpc.mock.calls[0][1] as { p_request_id: string }).p_request_id;
    ledger.add(accepted);
    throw new Error('Lost acknowledgement');
  });
  await dialog['save']();
  // A member reviewed the ledger and an administrator later deleted the row.
  ledger.clear();
  submit.mockImplementationOnce(async () => {
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_request_id: accepted });
    return { data: accepted, error: null };
  });
  await dialog['save']();

  expect(choose).toHaveBeenCalledOnce();
  expect(ledger.size).toBe(0);
  expect(notify.success).toHaveBeenCalledWith(
    'Earlier save reconciled. Check the ledger for its current status.',
  );
  expect(notify.success).not.toHaveBeenCalledWith('Expense added');
});

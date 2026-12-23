import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from './services/auth.service';
import { Transaction } from './services/api.service';
import { toLocalDate } from './shared/local-date';
import { TransactionsComponent } from './components/transactions/transactions.component';
import { TransactionSliderComponent } from './components/transactions/transaction-slider.component';
import { ExpensesComponent } from './components/expenses/expenses.component';
import { ExpenseSliderComponent } from './components/expenses/expense-slider.component';
import { IncomeComponent } from './components/income/income.component';
import { IncomeSliderComponent } from './components/income/income-slider.component';
import { SavingsComponent } from './components/savings/savings.component';
import { SavingsSliderComponent } from './components/savings/savings-slider.component';

const accounts = [
  { id: 'a1', name: 'Bank', type: 'BANK', balance: 5000, currency: 'PHP' },
  { id: 'a2', name: 'Cash', type: 'CASH', balance: 300, currency: 'PHP' },
  { id: 'a3', name: 'Piggy', type: 'SAVINGS', balance: 100, currency: 'PHP' },
  { id: 'a4', name: 'Card', type: 'CREDIT', balance: -200, currency: 'PHP' },
];
const refs = [
  { id: 'c1', name: 'Food', isActive: true },
  { id: 'c2', name: 'Salary', isActive: true },
  { id: 'c3', name: 'Emergency Fund', isActive: true },
];

const base = { id: 't1', date: '2026-12-02T10:00:00.000Z', userId: 'u1' };
const expense: Transaction = { ...base, description: 'Lunch', amount: 150.5, type: 'EXPENSE', expenseType: 'FIXED', category: 'Food', expenseDate: '2026-12-01T00:00:00.000Z', accountId: 'a1', toAccountId: undefined, transferFee: 0 };
const income: Transaction = { ...base, description: 'Pay day', amount: 2000, type: 'INCOME', category: 'Salary', accountId: 'a2', transferFee: 0 };
const transfer: Transaction = { ...base, description: 'Move cash', amount: 500, type: 'TRANSFER', category: 'Transfer', accountId: 'a1', toAccountId: 'a2', transferFee: 15 };
const savings: Transaction = { ...base, description: 'Rainy day', amount: 250, type: 'SAVINGS', category: 'Emergency Fund', accountId: 'a1', toAccountId: 'a3', transferFee: 0 };
const fallbackDate = toLocalDate(new Date(base.date));

/** What the edit form must send back for an untouched record. */
const full = (tx: Transaction, expenseType: string | null, expenseDate: string) => ({
  description: tx.description, amount: tx.amount, type: tx.type, expenseType, category: tx.category,
  accountId: tx.accountId, toAccountId: tx.toAccountId ?? null, transferFee: tx.transferFee ?? 0, expenseDate,
});

interface Case { name: string; page: Type<unknown>; slider: Type<unknown>; tx: Transaction; expected: object }
const cases: Case[] = [
  { name: 'Transactions page, expense', page: TransactionsComponent, slider: TransactionSliderComponent, tx: expense, expected: full(expense, 'FIXED', '2026-12-01') },
  { name: 'Transactions page, income', page: TransactionsComponent, slider: TransactionSliderComponent, tx: income, expected: full(income, null, fallbackDate) },
  { name: 'Transactions page, transfer', page: TransactionsComponent, slider: TransactionSliderComponent, tx: transfer, expected: full(transfer, null, fallbackDate) },
  { name: 'Transactions page, savings', page: TransactionsComponent, slider: TransactionSliderComponent, tx: savings, expected: full(savings, null, fallbackDate) },
  { name: 'Expenses page', page: ExpensesComponent, slider: ExpenseSliderComponent, tx: expense,
    expected: { description: 'Lunch', amount: 150.5, type: 'EXPENSE', expenseType: 'FIXED', category: 'Food', accountId: 'a1', expenseDate: '2026-12-01' } },
  { name: 'Income page', page: IncomeComponent, slider: IncomeSliderComponent, tx: income,
    expected: { description: 'Pay day', amount: 2000, type: 'INCOME', category: 'Salary', accountId: 'a2' } },
  { name: 'Savings page', page: SavingsComponent, slider: SavingsSliderComponent, tx: savings,
    expected: { description: 'Rainy day', amount: 250, type: 'SAVINGS', category: 'Emergency Fund', accountId: 'a1', toAccountId: 'a3' } },
];

describe('Edit opens with the stored values and sends them back unchanged', () => {
  beforeEach(() => {
    // The test runtime has no localStorage, and AuthService reads it when it is created.
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    }));
    window.matchMedia = (globalThis as any).matchMedia;
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    TestBed.inject(AuthService).currentUser.set({ id: 'u1', name: 'Test', email: 't@example.com' });
  });

  /** Answers every request the page and its slider make on load. */
  function flushLoads(http: HttpTestingController, txs: Transaction[]): void {
    for (const req of http.match(() => true)) {
      const url = req.request.url;
      if (req.request.method !== 'GET') continue;
      if (url.endsWith('/transactions')) req.flush({ success: true, data: txs });
      else if (url.endsWith('/accounts')) req.flush({ success: true, data: accounts });
      else if (url.includes('/refs/')) req.flush({ success: true, data: refs });
      else if (url.endsWith('/savings-goal')) req.flush({ success: true, monthlySavingsGoal: 0 });
      else req.flush({ success: true, data: [] });
    }
  }

  it.each(cases)('$name', async ({ page, slider, tx, expected }) => {
    const fixture = TestBed.createComponent(page);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    flushLoads(http, [tx]);
    fixture.detectChanges();

    (fixture.componentInstance as any).startEdit(tx);
    fixture.detectChanges();
    flushLoads(http, [tx]);

    const sliderInstance = fixture.debugElement.query(By.directive(slider)).componentInstance as { onSubmit(): void };
    sliderInstance.onSubmit();

    const put = http.expectOne(r => r.method === 'PUT');
    expect(put.request.url.endsWith(`/transactions/${tx.id}`)).toBe(true);
    expect(put.request.body).toEqual(expected);
  });

  it('the transaction form cannot change the type of a saved record', async () => {
    const fixture = TestBed.createComponent(TransactionsComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    flushLoads(http, [savings]);
    (fixture.componentInstance as any).startEdit(savings);
    fixture.detectChanges();
    flushLoads(http, [savings]);
    await fixture.whenStable();
    fixture.detectChanges();
    const select = fixture.nativeElement.ownerDocument.querySelector('#transaction-slider-f1') as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(Array.from(select.options).map(o => o.value)).toContain('SAVINGS');
  });
});

describe('Edits of old or unlinked records (A6)', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    }));
    window.matchMedia = (globalThis as any).matchMedia;
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    TestBed.inject(AuthService).currentUser.set({ id: 'u1', name: 'Test', email: 't@example.com' });
  });

  function flush(http: HttpTestingController, txs: Transaction[]): void {
    for (const req of http.match(() => true)) {
      const url = req.request.url;
      if (req.request.method !== 'GET') continue;
      if (url.endsWith('/transactions')) req.flush({ success: true, data: txs });
      else if (url.includes('/accounts')) req.flush({ success: true, data: accounts });
      else if (url.includes('/refs/')) req.flush({ success: true, data: refs });
      else if (url.endsWith('/savings-goal')) req.flush({ success: true, monthlySavingsGoal: 0 });
      else req.flush({ success: true, data: [] });
    }
  }

  async function submit(page: Type<unknown>, slider: Type<unknown>, tx: Transaction, change?: (s: any) => void) {
    const fixture = TestBed.createComponent(page);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    flush(http, [tx]);
    fixture.detectChanges();
    (fixture.componentInstance as any).startEdit(tx);
    fixture.detectChanges();
    flush(http, [tx]);
    await fixture.whenStable();
    const sliderInstance = fixture.debugElement.query(By.directive(slider)).componentInstance as any;
    change?.(sliderInstance);
    sliderInstance.onSubmit();
    return { http, sliderInstance };
  }

  it('an expense with no expenseDate keeps its own day on the Expenses page', async () => {
    const tx = { ...expense, expenseDate: undefined } as Transaction;
    const { http } = await submit(ExpensesComponent, ExpenseSliderComponent, tx);
    expect(http.expectOne(r => r.method === 'PUT').request.body.expenseDate).toBe(fallbackDate);
  });

  const noAccount: { name: string; page: Type<unknown>; slider: Type<unknown>; tx: Transaction }[] = [
    { name: 'Expenses page', page: ExpensesComponent, slider: ExpenseSliderComponent, tx: { ...expense, accountId: null } as any },
    { name: 'Income page', page: IncomeComponent, slider: IncomeSliderComponent, tx: { ...income, accountId: null } as any },
    { name: 'Savings page', page: SavingsComponent, slider: SavingsSliderComponent, tx: { ...savings, accountId: null, toAccountId: null } as any },
    { name: 'Transactions page, expense', page: TransactionsComponent, slider: TransactionSliderComponent, tx: { ...expense, accountId: null } as any },
    { name: 'Transactions page, income', page: TransactionsComponent, slider: TransactionSliderComponent, tx: { ...income, accountId: null } as any },
    { name: 'Transactions page, transfer', page: TransactionsComponent, slider: TransactionSliderComponent, tx: { ...transfer, accountId: null, toAccountId: null } as any },
    { name: 'Transactions page, savings', page: TransactionsComponent, slider: TransactionSliderComponent, tx: { ...savings, accountId: null, toAccountId: null } as any },
  ];

  it.each(noAccount)('a record with no account keeps none and a title edit is sent: $name', async ({ page, slider, tx }) => {
    const { http, sliderInstance } = await submit(page, slider, tx, s => { s.localDescription = 'New title'; });
    expect(sliderInstance.localAccountId).toBe('');
    const body = http.expectOne(r => r.method === 'PUT').request.body;
    expect(body.description).toBe('New title');
    expect(body.accountId).toBe('');
  });

  it('a savings edit from a card is not blocked by the balance check', async () => {
    const tx = { ...savings, accountId: 'a4', amount: 250 } as Transaction;
    const { http } = await submit(SavingsComponent, SavingsSliderComponent, tx, s => { s.localAmount = 400; });
    expect(http.expectOne(r => r.method === 'PUT').request.body).toMatchObject({ accountId: 'a4', amount: 400 });
  });

  it('a savings edit that changes neither amount nor source skips the balance check', async () => {
    const tx = { ...savings, accountId: 'a2', amount: 900 } as Transaction; // Cash holds 300 now
    const { http } = await submit(SavingsComponent, SavingsSliderComponent, tx, s => { s.localDescription = 'Renamed'; });
    expect(http.expectOne(r => r.method === 'PUT').request.body).toMatchObject({ description: 'Renamed', amount: 900 });
  });
});

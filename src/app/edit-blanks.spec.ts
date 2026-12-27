import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from './services/auth.service';
import { Transaction } from './services/api.service';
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
  { id: 'a9', name: 'Old wallet', type: 'CASH', balance: 0, currency: 'PHP', archivedAt: '2026-01-01T00:00:00Z' },
];
const refs = [{ id: 'c1', name: 'Food', isActive: true }, { id: 'c2', name: 'Salary', isActive: true }, { id: 'c3', name: 'Emergency Fund', isActive: true }];
const base = { id: 't1', date: '2026-12-02T10:00:00.000Z', userId: 'u1', transferFee: 0, amount: 100 };

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
  });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  window.matchMedia = (globalThis as any).matchMedia;
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(AuthService).currentUser.set({ id: 'u1', name: 'Test', email: 't@example.com' });
});

type Pending = ReturnType<HttpTestingController['match']>;
const answer = (req: Pending[number], txs: Transaction[]) => {
  const url = req.request.url;
  if (url.endsWith('/transactions')) req.flush({ success: true, data: txs });
  else if (url.endsWith('/accounts')) req.flush({ success: true, data: accounts });
  else if (url.includes('/refs/')) req.flush({ success: true, data: refs });
  else req.flush({ success: true, data: [], monthlySavingsGoal: 0 });
};

/** Opens the page, answers only the transaction list, edits `tx`, and only then lets accounts and categories arrive. */
async function editBeforeListsLoad(page: Type<unknown>, slider: Type<unknown>, tx: Transaction) {
  const fixture = TestBed.createComponent(page);
  const http = TestBed.inject(HttpTestingController);
  fixture.detectChanges();
  const first = http.match(() => true).filter(r => r.request.method === 'GET');
  first.filter(r => r.request.url.endsWith('/transactions')).forEach(r => answer(r, [tx]));
  const late = first.filter(r => !r.request.url.endsWith('/transactions'));
  fixture.detectChanges();
  (fixture.componentInstance as any).startEdit(tx);
  fixture.detectChanges();
  late.forEach(r => answer(r, [tx]));
  http.match(() => true).filter(r => r.request.method === 'GET').forEach(r => answer(r, [tx]));
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const sliderInstance = fixture.debugElement.query(By.directive(slider)).componentInstance as any;
  return { fixture, http, sliderInstance };
}

const cases: { name: string; page: Type<unknown>; slider: Type<unknown>; tx: Transaction }[] = [
  { name: 'Expenses', page: ExpensesComponent, slider: ExpenseSliderComponent, tx: { ...base, description: 'Old', type: 'EXPENSE', category: '', accountId: null } as any },
  { name: 'Income', page: IncomeComponent, slider: IncomeSliderComponent, tx: { ...base, description: 'Old', type: 'INCOME', category: '', accountId: null } as any },
  { name: 'Savings', page: SavingsComponent, slider: SavingsSliderComponent, tx: { ...base, description: 'Old', type: 'SAVINGS', category: '', accountId: null, toAccountId: null } as any },
  { name: 'Transactions', page: TransactionsComponent, slider: TransactionSliderComponent, tx: { ...base, description: 'Old', type: 'EXPENSE', category: '', accountId: null } as any },
];

describe('Editing a record with no account and no category (Task 2)', () => {
  it.each(cases)('$name: opening Edit before the lists load keeps both blank, and a title edit is sent', async ({ page, slider, tx }) => {
    const { http, sliderInstance, fixture } = await editBeforeListsLoad(page, slider, tx);
    expect(sliderInstance.localAccountId).toBe('');
    expect(sliderInstance.localCategory).toBe('');
    const options = Array.from((fixture.nativeElement.ownerDocument as Document).querySelectorAll('option')).map(o => o.textContent?.trim());
    expect(options).toContain('Choose a category');
    sliderInstance.localDescription = 'New title';
    sliderInstance.onSubmit();
    const body = http.expectOne(r => r.method === 'PUT').request.body;
    expect(body).toMatchObject({ description: 'New title', accountId: '', category: '' });
  });
});

describe('Adding a record after editing one on an archived account', () => {
  it.each([
    { name: 'Expenses', page: ExpensesComponent, tx: { ...base, description: 'Old', type: 'EXPENSE', category: 'Food', accountId: 'a9' } },
    { name: 'Income', page: IncomeComponent, tx: { ...base, description: 'Old', type: 'INCOME', category: 'Salary', accountId: 'a9' } },
  ] as { name: string; page: Type<unknown>; tx: any }[])('$name: the form goes back to the first active account', async ({ page, tx }) => {
    const fixture = TestBed.createComponent(page);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.match(() => true).filter(r => r.request.method === 'GET').forEach(r => answer(r, [tx as any]));
    fixture.detectChanges();
    const p = fixture.componentInstance as any;
    p.startEdit(tx);
    expect(p.accountId).toBe('a9');
    p.closeSlider();
    p.openCreateSlider();
    expect(p.accountId).toBe('a1');
  });
});

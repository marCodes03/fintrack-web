import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AccountSliderComponent } from './components/accounts/account-slider.component';
import { IncomeSliderComponent } from './components/income/income-slider.component';
import { ExpenseSliderComponent } from './components/expenses/expense-slider.component';

function setup() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
  });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  return TestBed.inject(HttpTestingController);
}

describe('income form request ID', () => {
  it('is created per new record, kept on retry, and renewed after a save', () => {
    const http = setup();
    const fixture = TestBed.createComponent(IncomeSliderComponent);
    const slider = fixture.componentInstance as any;
    const open = () => {
      fixture.componentRef.setInput('accounts', [{ id: 'a1', name: 'Bank', type: 'BANK', balance: 0, currency: 'PHP' }]);
      fixture.componentRef.setInput('isOpen', true);
      fixture.detectChanges();
      http.match(r => r.method === 'GET').forEach(r => r.flush({ success: true, data: [] }));
      slider.localDescription = 'Pay';
      slider.localAmount = 100;
      slider.localCategory = 'Salary';
      slider.localAccountId = 'a1';
    };
    const send = () => { slider.onSubmit(); return http.expectOne(r => r.method === 'POST'); };

    open();
    const first = send();
    const id = first.request.body.clientRequestId as string;
    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThanOrEqual(8);
    first.flush({ success: false, message: 'Server hiccup' }, { status: 500, statusText: 'Error' });

    const retry = send();
    expect(retry.request.body.clientRequestId).toBe(id);
    retry.flush({ success: true, data: {} });

    fixture.componentRef.setInput('isOpen', false);
    fixture.detectChanges();
    open();
    const next = send();
    expect(next.request.body.clientRequestId).not.toBe(id);
  });
});

describe('account form balance', () => {
  function openEdit(type: string, stored: number) {
    const http = setup();
    const fixture = TestBed.createComponent(AccountSliderComponent);
    fixture.componentRef.setInput('isEditMode', true);
    fixture.componentRef.setInput('editingId', 'a1');
    fixture.componentRef.setInput('name', 'Visa');
    fixture.componentRef.setInput('type', type);
    fixture.componentRef.setInput('balance', stored);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    return { http, slider: fixture.componentInstance as any };
  }

  it('a rename alone sends no balance', () => {
    const { http, slider } = openEdit('BANK', 100);
    slider.localName = 'Renamed';
    slider.onSubmit();
    const put = http.expectOne(r => r.method === 'PUT');
    expect(put.request.body).toEqual({ name: 'Renamed', type: 'BANK' });
  });

  it('a changed balance sends balance and expectedBalance', () => {
    const { http, slider } = openEdit('BANK', 100);
    slider.localBalance = 150.5;
    slider.onSubmit();
    expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'Visa', type: 'BANK', balance: 150.5, expectedBalance: 100 });
  });

  it('a card shows the amount owed and sends signed values on both', () => {
    const { http, slider } = openEdit('CREDIT', -200);
    expect(slider.localBalance).toBe(200);
    slider.onSubmit();
    expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'Visa', type: 'CREDIT' });
    slider.localBalance = 300;
    slider.onSubmit();
    expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'Visa', type: 'CREDIT', balance: -300, expectedBalance: -200 });
  });

  it('asks the page to reload when the balance changed on the server', () => {
    const { http, slider } = openEdit('BANK', 100);
    let stale = 0;
    slider.stale.subscribe(() => stale++);
    slider.localBalance = 500;
    slider.onSubmit();
    http.expectOne(r => r.method === 'PUT').flush({ success: false, code: 'BALANCE_CHANGED', message: 'x' }, { status: 409, statusText: 'Conflict' });
    expect(stale).toBe(1);
    expect(slider.errorMessage()).toBe('x');
  });
});

describe('forms keep what the person typed when a list reloads (A4)', () => {
  it('account form: after BALANCE_CHANGED and a reload the typed values and message stay, and the next PUT uses the new balance', () => {
    const http = setup();
    const fixture = TestBed.createComponent(AccountSliderComponent);
    fixture.componentRef.setInput('isEditMode', true);
    fixture.componentRef.setInput('editingId', 'a1');
    fixture.componentRef.setInput('name', 'Visa');
    fixture.componentRef.setInput('type', 'BANK');
    fixture.componentRef.setInput('balance', 100);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    const slider = fixture.componentInstance as any;
    slider.localName = 'My bank';
    slider.localBalance = 500;
    slider.onSubmit();
    http.expectOne(r => r.method === 'PUT').flush({ success: false, code: 'BALANCE_CHANGED', message: 'Moved.' }, { status: 409, statusText: 'Conflict' });

    // The page reloads the accounts and passes the fresh balance to the open form.
    fixture.componentRef.setInput('balance', 130);
    fixture.detectChanges();
    expect(slider.localName).toBe('My bank');
    expect(slider.localBalance).toBe(500);
    expect(slider.errorMessage()).toBe('Moved.');
    expect(fixture.nativeElement.textContent).toContain('Balance is now');

    slider.onSubmit();
    expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'My bank', type: 'BANK', balance: 500, expectedBalance: 130 });
  });

  it('a new expense form opened before the accounts load still gets a default account', () => {
    const http = setup();
    const fixture = TestBed.createComponent(ExpenseSliderComponent);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    http.match(() => true);
    const slider = fixture.componentInstance as any;
    expect(slider.localAccountId).toBe('');
    slider.localDescription = 'Lunch';

    fixture.componentRef.setInput('accounts', [{ id: 'a1', name: 'Bank', type: 'BANK', balance: 0, currency: 'PHP' }]);
    fixture.componentRef.setInput('categories', [{ id: 'c1', name: 'Food', isActive: true }]);
    fixture.detectChanges();
    expect(slider.localAccountId).toBe('a1');
    expect(slider.localCategory).toBe('Food');
    expect(slider.localDescription).toBe('Lunch');
  });
});

describe('account form leftover decimals (A5)', () => {
  it('sends expectedBalance in exact centavos', () => {
    const http = setup();
    const fixture = TestBed.createComponent(AccountSliderComponent);
    fixture.componentRef.setInput('isEditMode', true);
    fixture.componentRef.setInput('editingId', 'a1');
    fixture.componentRef.setInput('name', 'Bank');
    fixture.componentRef.setInput('type', 'BANK');
    fixture.componentRef.setInput('balance', 0.1 + 0.2);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    const slider = fixture.componentInstance as any;
    slider.localBalance = 5;
    slider.onSubmit();
    expect(http_put(http).request.body.expectedBalance).toBe(0.3);
  });
});
function http_put(http: HttpTestingController) { return http.expectOne(r => r.method === 'PUT'); }

describe('a repeated request ID with different details (A3)', () => {
  it('asks the page to reload and shows the message', () => {
    const http = setup();
    const fixture = TestBed.createComponent(IncomeSliderComponent);
    const slider = fixture.componentInstance as any;
    fixture.componentRef.setInput('accounts', [{ id: 'a1', name: 'Bank', type: 'BANK', balance: 0, currency: 'PHP' }]);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    http.match(r => r.method === 'GET').forEach(r => r.flush({ success: true, data: [] }));
    slider.localDescription = 'Pay';
    slider.localAmount = 1000;
    slider.localCategory = 'Salary';
    slider.localAccountId = 'a1';
    let stale = 0;
    slider.stale.subscribe(() => stale++);
    slider.onSubmit();
    http.expectOne(r => r.method === 'POST').flush(
      { success: false, code: 'REQUEST_ID_REUSED', message: 'Your first save went through with different details.' },
      { status: 409, statusText: 'Conflict' });
    expect(stale).toBe(1);
    expect(slider.errorMessage()).toContain('different details');
  });
});

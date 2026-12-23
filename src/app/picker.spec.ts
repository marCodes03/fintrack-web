import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { Account } from './services/api.service';
import { pickerAccounts } from './shared/picker-accounts';
import { IncomeSliderComponent } from './components/income/income-slider.component';

const bank: Account = { id: 'a1', name: 'Bank', type: 'BANK', balance: 100, currency: 'PHP' } as Account;
const old: Account = { id: 'a2', name: 'Old wallet', type: 'CASH', balance: 0, currency: 'PHP', archivedAt: '2026-01-01T00:00:00Z' } as Account;
const other: Account = { id: 'a3', name: 'Other archived', type: 'CASH', balance: 0, currency: 'PHP', archivedAt: '2026-01-01T00:00:00Z' } as Account;

describe('pickerAccounts (B6)', () => {
  it('adds only the archived account the edited record uses, named as archived', () => {
    const list = pickerAccounts([bank], [bank, old, other], ['a2', null]);
    expect(list.map(a => a.name)).toEqual(['Bank', 'Old wallet (Archived)']);
  });
  it('returns the active list unchanged when the record uses an active account', () => {
    const active = [bank];
    expect(pickerAccounts(active, [bank, old], ['a1'])).toBe(active);
  });
});

describe('account picker label for a card (B5)', () => {
  it('shows the amount owed, not a negative peso amount', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
    });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(IncomeSliderComponent);
    fixture.componentRef.setInput('accounts', [{ id: 'c1', name: 'Visa', type: 'CREDIT', balance: -250, currency: 'PHP' }]);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    http.match(() => true);
    await fixture.whenStable();
    fixture.detectChanges();
    const options = Array.from((fixture.nativeElement.ownerDocument as Document).querySelectorAll('#income-slider-f4 option')).map(o => o.textContent?.trim());
    expect(options).toContain('Visa (₱250.00 owed)');
  });
});

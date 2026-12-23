import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from './services/auth.service';
import { DashboardComponent } from './components/dashboard/dashboard.component';
import { SavingsComponent } from './components/savings/savings.component';
import { BudgetsComponent } from './components/budgets/budgets.component';

describe('A page where only one request fails shows the error banner, not empty data (A7)', () => {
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

  const cases: { name: string; page: Type<unknown>; failing: string }[] = [
    { name: 'Dashboard, savings goal', page: DashboardComponent, failing: '/user/savings-goal' },
    { name: 'Dashboard, budget goal', page: DashboardComponent, failing: '/budget-goals' },
    { name: 'Savings, goal', page: SavingsComponent, failing: '/user/savings-goal' },
    { name: 'Budgets, accounts', page: BudgetsComponent, failing: '/accounts' },
  ];

  it.each(cases)('$name', ({ page, failing }) => {
    const fixture = TestBed.createComponent(page);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    // Only the page's own request fails. A child form may ask for the same URL too, and it asks after the page.
    const all = http.match(() => true).filter(r => r.request.method === 'GET');
    const target = all.filter(r => r.request.url.endsWith(failing)).at(-1);
    for (const req of all) {
      const url = req.request.url;
      if (req === target) {
        req.flush({ success: false }, { status: 503, statusText: 'Unavailable' });
      } else if (url.endsWith('/savings-goal')) req.flush({ success: true, monthlySavingsGoal: 0 });
      else if (url.endsWith('/budget-goals')) req.flush({ success: true, data: { monthlyLimit: 0, savingsGoal: 0 } });
      else req.flush({ success: true, data: [] });
    }
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain("We couldn't load your data");
    expect(text).not.toContain('No goal set');
  });
});

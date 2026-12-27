import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from './services/auth.service';
import { AccountsComponent } from './components/accounts/accounts.component';
import { AccountSliderComponent } from './components/accounts/account-slider.component';

const acc = (id: string, name: string, balance: number, archivedAt: string | null = null) =>
  ({ id, name, type: 'BANK', balance, currency: 'PHP', archivedAt });

function setup() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
  });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  window.matchMedia = (globalThis as any).matchMedia;
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: 'login', children: [] }])] });
  TestBed.inject(AuthService).currentUser.set({ id: 'u1', name: 'Test', email: 't@example.com' });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(AccountsComponent);
  const page = fixture.componentInstance as any;
  const flushTypes = () => http.match(r => r.url.includes('/refs/')).forEach(r => r.flush({ success: true, data: [] }));
  const loads = () => http.match(r => r.method === 'GET' && r.url.endsWith('/accounts'));
  fixture.detectChanges();
  loads().forEach(r => r.flush({ success: true, data: [acc('bank', 'Bank', 100), acc('old', 'Old', 0, '2026-01-01T00:00:00Z')] }));
  flushTypes();
  fixture.detectChanges();
  const slider = () => fixture.debugElement.query(By.directive(AccountSliderComponent)).componentInstance as any;
  return { http, fixture, page, slider, loads, flushTypes };
}

describe('Account form and a balance that reloads in the background', () => {
  /** Edit Bank (100) while a restore is still in flight, then let the page reload Bank as 80. */
  function editWhileReloadArrives() {
    const ctx = setup();
    const { http, fixture, page } = ctx;
    page.restoreAccount(acc('old', 'Old', 0, '2026-01-01T00:00:00Z'));
    page.startEdit(acc('bank', 'Bank', 100));
    fixture.detectChanges();
    http.expectOne(r => r.method === 'POST' && r.url.endsWith('/accounts/old/restore')).flush({ success: true });
    ctx.loads().forEach(r => r.flush({ success: true, data: [acc('bank', 'Bank', 80), acc('old', 'Old', 0)] }));
    fixture.detectChanges();
    return ctx;
  }

  it('a rename alone sends no balance and no expectedBalance', () => {
    const { http, slider } = editWhileReloadArrives();
    slider().localName = 'Renamed';
    slider().onSubmit();
    expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'Renamed', type: 'BANK' });
  });

  it('a typed balance is sent with the balance the person saw, not the reloaded one', () => {
    const { http, slider } = editWhileReloadArrives();
    slider().localBalance = 500;
    slider().onSubmit();
    expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'Bank', type: 'BANK', balance: 500, expectedBalance: 100 });
  });

  it('when the page already holds the newer balance, BALANCE_CHANGED shows it at once and the next save uses it', () => {
    const { http, fixture, page, slider, loads } = editWhileReloadArrives(); // form opened on 100, page now holds 80
    slider().localBalance = 500;
    slider().onSubmit();
    http.expectOne(r => r.method === 'PUT').flush({ success: false, code: 'BALANCE_CHANGED', message: 'Moved.' }, { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Balance is now');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('80.00');
    // The reload that follows brings the same 80: no input changes, and nothing may hang.
    loads().forEach(r => r.flush({ success: true, data: [acc('bank', 'Bank', 80), acc('old', 'Old', 0)] }));
    fixture.detectChanges();
    expect(page.balance).toBe(80);
    slider().onSubmit();
    expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'Bank', type: 'BANK', balance: 500, expectedBalance: 80 });
  });

  describe('after BALANCE_CHANGED', () => {
    function conflict() {
      const ctx = setup();
      ctx.page.startEdit(acc('bank', 'Bank', 100));
      ctx.fixture.detectChanges();
      ctx.slider().localBalance = 500;
      ctx.slider().onSubmit();
      ctx.http.expectOne(r => r.method === 'PUT').flush({ success: false, code: 'BALANCE_CHANGED', message: 'Moved.' }, { status: 409, statusText: 'Conflict' });
      ctx.fixture.detectChanges();
      return ctx;
    }

    it('does not show "Balance is now" while the reload is pending', () => {
      const { fixture, loads } = conflict();
      expect(loads()).toHaveLength(1); // the page is reloading
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Balance is now');
    });

    it('does not show it when the reload fails', () => {
      const { fixture, loads } = conflict();
      loads().forEach(r => r.flush({ success: false }, { status: 503, statusText: 'Unavailable' }));
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Balance is now');
    });

    it('shows the new balance once the reload succeeds, and the next save sends it as expectedBalance', () => {
      const { http, fixture, slider, loads } = conflict();
      loads().forEach((r: TestRequest) => r.flush({ success: true, data: [acc('bank', 'Bank', 130), acc('old', 'Old', 0, '2026-01-01T00:00:00Z')] }));
      fixture.detectChanges();
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Balance is now');
      expect(text).toContain('130.00');
      slider().onSubmit();
      expect(http.expectOne(r => r.method === 'PUT').request.body).toEqual({ name: 'Bank', type: 'BANK', balance: 500, expectedBalance: 130 });
    });
  });
});

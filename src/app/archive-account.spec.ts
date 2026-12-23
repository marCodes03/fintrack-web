import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AccountsComponent } from './components/accounts/accounts.component';

describe('Archive account', () => {
  it('sends POST /archive and never a DELETE', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
    });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: 'login', children: [] }])] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(AccountsComponent);
    fixture.detectChanges();
    http.match(r => r.method === 'GET').forEach(r => r.flush({ success: true, data: [] }));

    const page = fixture.componentInstance as any;
    page.accountToDelete.set({ id: 'a1', name: 'Old', type: 'BANK', balance: 0, currency: 'PHP' });
    page.executeArchive();

    expect(http.match(r => r.method === 'DELETE')).toHaveLength(0);
    const req = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/accounts/a1/archive'));
    expect(req.request.body).toEqual({});
  });
});

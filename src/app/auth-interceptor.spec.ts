import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { authInterceptor } from './services/auth.interceptor';
import { ApiService } from './services/api.service';

describe('auth interceptor', () => {
  it('tells the API which page version is calling', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
    });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting(), provideRouter([])],
    });
    const http = TestBed.inject(HttpClient);
    const ctrl = TestBed.inject(HttpTestingController);
    const apiUrl = TestBed.inject(ApiService).apiUrl;

    http.put(`${apiUrl}/transactions/t1`, {}).subscribe();
    const req = ctrl.expectOne(`${apiUrl}/transactions/t1`);
    expect(req.request.headers.get('X-FinTrack-Client')).toBe('2');
    expect(req.request.headers.get('X-Requested-With')).toBe('fintrack');
  });
});

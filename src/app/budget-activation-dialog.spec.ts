import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from './services/auth.service';
import { BudgetsComponent } from './components/budgets/budgets.component';

const plan = { id: 'p1', name: 'Dec plan', timeframe: JSON.stringify({ details: { startDay: 1, endDay: 31 } }), isActive: false, items: [], userId: 'u1' };

function setup() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k), clear: () => store.clear(),
  });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  window.matchMedia = (globalThis as any).matchMedia;
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(AuthService).currentUser.set({ id: 'u1', name: 'Test', email: 't@example.com' });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(BudgetsComponent);
  fixture.detectChanges();
  const answerLoads = () => http.match(r => r.method === 'GET').forEach(r => {
    const url = r.request.url;
    if (url.endsWith('/budget-plans')) r.flush({ success: true, data: [plan] });
    else if (url.endsWith('/accounts')) r.flush({ success: true, data: [{ id: 'a1', name: 'Bank', type: 'BANK', balance: 0, currency: 'PHP' }] });
    else if (url.endsWith('/savings-goal')) r.flush({ success: true, monthlySavingsGoal: 0 });
    else if (url.endsWith('/budget-goals')) r.flush({ success: true, data: { groups: [] } });
    else r.flush({ success: true, data: [] });
  });
  answerLoads();
  fixture.detectChanges();
  const page = fixture.componentInstance as any;
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  return { http, fixture, page, answerLoads, text };
}

describe('Period end dates (Task 1)', () => {
  afterEach(() => vi.useRealTimers());
  const monthly = (startDay: number, endDay: number) => ({ ...plan, timeframe: JSON.stringify({ details: { startDay, endDay } }) });
  const open = (today: Date, p: any) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(today);
    const ctx = setup();
    ctx.page.openImplementModal(p);
    return ctx.page;
  };

  it('a: day 1 to 30 opened in February 2027 ends on 28 February', () => {
    const page = open(new Date(2027, 1, 10), monthly(1, 30));
    expect([page.implementStartDate, page.implementEndDate]).toEqual(['2027-02-01', '2027-02-28']);
  });

  it('b: the same plan opened in March 2027 ends on 30 March', () => {
    const page = open(new Date(2027, 2, 10), monthly(1, 30));
    expect([page.implementStartDate, page.implementEndDate]).toEqual(['2027-03-01', '2027-03-30']);
  });

  it('c: changing the start date to 1 February 2027 gives 28 February', () => {
    const page = open(new Date(2027, 2, 10), monthly(1, 30));
    page.onStartDateChange('2027-02-01');
    expect(page.implementEndDate).toBe('2027-02-28');
  });

  it('d: day 1 to 15 in December 2026 keeps its end date', () => {
    expect(open(new Date(2026, 11, 5), monthly(1, 15)).implementEndDate).toBe('2026-12-15');
  });

  it('d: day 16 to 30 in December 2026 keeps its end date', () => {
    expect(open(new Date(2026, 11, 5), monthly(16, 30)).implementEndDate).toBe('2026-12-30');
  });

  it('e: a plan from day 25 to day 5 still ends in the next month', () => {
    const page = open(new Date(2026, 11, 5), monthly(25, 5));
    expect([page.implementStartDate, page.implementEndDate]).toEqual(['2026-12-25', '2027-01-05']);
  });
});

describe('Activate-plan dialog (3.3)', () => {
  it('sends only the dates, the account and execute', () => {
    const { http, fixture, page } = setup();
    page.openImplementModal(plan);
    page.executeImplementPlan();
    const body = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/budget-plans/p1/implement')).request.body;
    expect(Object.keys(body).sort()).toEqual(['accountId', 'endDate', 'execute', 'startDate']);
    expect(body.accountId).toBe('a1');
    fixture.detectChanges();
  });

  it('on failure the dialog stays open and shows the error inside it, and the button comes back', () => {
    const { http, fixture, page, text } = setup();
    page.openImplementModal(plan);
    fixture.detectChanges();
    page.executeImplementPlan();
    fixture.detectChanges();
    const button = () => (fixture.nativeElement.ownerDocument as Document).querySelector('[aria-label="Implement budget plan"] button') as HTMLButtonElement;
    expect(button().disabled).toBe(true); // disabled while saving
    http.expectOne(r => r.method === 'POST').flush(
      { success: false, code: 'PLAN_PERIOD_USED', message: 'This plan already created transactions for 2026-12-01 to 2026-12-31. Choose other dates, or delete those transactions first.' },
      { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    expect(page.isImplementModalOpen()).toBe(true);
    const dialog = (fixture.nativeElement.ownerDocument as Document).querySelector('[aria-label="Implement budget plan"]') as HTMLElement;
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('already created transactions for 2026-12-01 to 2026-12-31');
    expect(button().disabled).toBe(false);
    expect(text()).not.toContain('Failed to activate'); // nothing extra behind the dialog
  });

  it('on success the dialog closes and the server message is shown', () => {
    const { http, fixture, page, answerLoads, text } = setup();
    page.openImplementModal(plan);
    page.executeImplementPlan();
    http.expectOne(r => r.method === 'POST').flush({ success: true, message: 'Budget plan activated and transactions recorded.', data: plan });
    answerLoads();
    fixture.detectChanges();
    expect(page.isImplementModalOpen()).toBe(false);
    expect(text()).toContain('Budget plan activated and transactions recorded.');
  });

  describe('closing while saving (Task 2)', () => {
    const dialogEl = (fixture: any) => (fixture.nativeElement.ownerDocument as Document).querySelector('[aria-label="Implement budget plan"]') as HTMLElement;
    const cancel = (fixture: any) => Array.from(dialogEl(fixture).querySelectorAll('button')).find(b => b.textContent?.trim() === 'Cancel') as HTMLButtonElement;
    const scrim = (fixture: any) => dialogEl(fixture).previousElementSibling as HTMLElement;

    it('Cancel, Escape and a click outside leave the dialog open while saving', () => {
      const { fixture, page } = setup();
      page.openImplementModal(plan);
      fixture.detectChanges();
      page.executeImplementPlan();
      fixture.detectChanges();
      expect(cancel(fixture).disabled).toBe(true);
      cancel(fixture).click();
      expect(page.isImplementModalOpen()).toBe(true);
      dialogEl(fixture).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      page.closeImplementModal();
      expect(page.isImplementModalOpen()).toBe(true);
      scrim(fixture).click();
      fixture.detectChanges();
      expect(page.isImplementModalOpen()).toBe(true);
    });

    it('closes after a success', () => {
      const { http, fixture, page, answerLoads } = setup();
      page.openImplementModal(plan);
      page.executeImplementPlan();
      http.expectOne(r => r.method === 'POST').flush({ success: true, message: 'ok', data: plan });
      answerLoads();
      fixture.detectChanges();
      expect(page.isImplementModalOpen()).toBe(false);
    });

    it('Cancel works again after an error', () => {
      const { http, fixture, page } = setup();
      page.openImplementModal(plan);
      fixture.detectChanges();
      page.executeImplementPlan();
      http.expectOne(r => r.method === 'POST').flush({ success: false, code: 'PLAN_PERIOD_USED', message: 'used' }, { status: 409, statusText: 'Conflict' });
      fixture.detectChanges();
      expect(cancel(fixture).disabled).toBe(false);
      cancel(fixture).click();
      fixture.detectChanges();
      expect(page.isImplementModalOpen()).toBe(false);
    });
  });

  it('the plan card says "Activate for another period" for an active plan', () => {
    const { fixture, page, text } = setup();
    page.budgetPlans.set([{ ...plan, isActive: true }]);
    fixture.detectChanges();
    expect(text()).toContain('Activate for another period');
    expect(text()).not.toContain('Re-Implement Period');
  });
});

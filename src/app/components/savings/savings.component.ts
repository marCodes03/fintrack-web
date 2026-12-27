import { pickerAccounts } from '../../shared/picker-accounts';
import { LoadErrorComponent } from '../../shared/load-error.component';
import { AmountComponent } from '../../shared/amount.component';
import { IconComponent } from '../icon/icon.component';
import { Component, signal, inject, OnInit, computed, effect } from '@angular/core';
import { infiniteWindowScroll } from '../../shared/infinite-scroll';
import { RowMenuComponent, RowMenuItem } from '../../shared/row-menu.component';
import { DialogDirective } from '../../shared/dialog.directive';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ApiService, Transaction, Account, RefSavingCategory } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';
import { HeaderComponent } from '../header/header.component';
import { ResetPasswordComponent } from '../auth/reset-password/reset-password.component';
import { ConfirmDeleteModalComponent } from '../confirm-delete-modal/confirm-delete-modal.component';
import { SavingsSliderComponent } from './savings-slider.component';
import { DatePipe } from '@angular/common';

@Component({
  selector: 'app-savings',
  standalone: true,
  imports: [LoadErrorComponent, AmountComponent, RowMenuComponent, IconComponent, DialogDirective, HeaderComponent, ResetPasswordComponent, ConfirmDeleteModalComponent, SavingsSliderComponent, DatePipe, FormsModule],
  templateUrl: './savings.component.html'
})
export class SavingsComponent implements OnInit {
  protected readonly rowActions: RowMenuItem[] = [
    { key: 'edit', label: 'Edit savings record' },
    { key: 'delete', label: 'Delete savings record', danger: true }
  ];

  private apiService = inject(ApiService);
  private authService = inject(AuthService);
  protected readonly hideAmounts = this.authService.hideAmounts;
  private http = inject(HttpClient);
  private router = inject(Router);

  protected readonly transactions = signal<Transaction[]>([]);
  protected readonly accounts = signal<Account[]>([]);
  protected readonly allAccounts = signal<Account[]>([]);
  /** Accounts the edit form offers: the active ones plus the archived one the edited record uses. */
  protected readonly sliderAccounts = computed(() => {
    const tx = this.isEditMode() ? this.transactions().find(t => t.id === this.editingTransactionId()) : undefined;
    return tx ? pickerAccounts(this.accounts(), this.allAccounts(), [tx.accountId, tx.toAccountId]) : this.accounts();
  });
  protected readonly isResetModalOpen = signal<boolean>(false);
  protected readonly isLoading = signal<boolean>(true);
  protected readonly loadFailed = signal<boolean>(false);

  // Filter & Sort State
  protected readonly timeframeFilter = signal<string>('ALL');
  protected readonly customStartDate = signal<string>('');
  protected readonly customEndDate = signal<string>('');
  protected readonly categoryFilter = signal<string>('ALL');
  protected readonly sortOrder = signal<string>('DATE_DESC');

  // Slider State
  protected readonly isSliderOpen = signal<boolean>(false);
  protected readonly isEditMode = signal<boolean>(false);
  protected readonly editingTransactionId = signal<string | null>(null);

  // Goal State
  protected monthlySavingsGoal = signal<number>(0);
  protected currentMonthSavings = signal<number>(0);
  protected isGoalModalOpen = signal<boolean>(false);
  protected readonly goalError = signal<string | null>(null);
  protected localGoalValue: number | null = null;
  protected editedGoalAmount: number | null = null;
  protected readonly budgetPlans = signal<any[]>([]);

  // Form Fields for Slider
  protected description = '';
  protected amount: number | null = null;
  protected category = '';
  protected accountId = '';
  protected toAccountId = '';

  protected successMessage = signal<string | null>(null);
  protected errorMessage = signal<string | null>(null);
  protected readonly Math = Math;

  // Confirm Delete Modal state
  protected readonly isDeleteModalOpen = signal<boolean>(false);
  protected readonly txToDelete = signal<Transaction | null>(null);
  protected readonly isBulkDeleteModalOpen = signal<boolean>(false);
  protected readonly selectedIds = signal<Set<string>>(new Set());

  protected readonly isAllSelected = computed(() => {
    const current = this.filteredTransactions();
    if (current.length === 0) return false;
    return current.every(t => this.selectedIds().has(t.id));
  });

  protected readonly savingsCategories = signal<RefSavingCategory[]>([]);

  protected readonly filteredTransactions = computed(() => {
    let items = this.transactions().filter(tx => {
      if (this.categoryFilter() !== 'ALL' && tx.category !== this.categoryFilter()) {
        return false;
      }
      return this.matchesTimeframe(tx);
    });
    return this.sortTransactions(items);
  });

  protected readonly itemsToShow = signal<number>(10);

  protected readonly paginatedTransactions = computed(() => {
    return this.filteredTransactions().slice(0, this.itemsToShow());
  });

  protected loadMore(): void {
    if (this.itemsToShow() < this.filteredTransactions().length) {
      this.itemsToShow.update(val => val + 10);
    }
  }

  // Below 1024px the list grows with the page, so load more when the page nears its end
  private readonly pageScroll = infiniteWindowScroll({
    hasMore: () => this.itemsToShow() < this.filteredTransactions().length,
    loadMore: () => this.loadMore(),
    deps: () => this.itemsToShow()
  });

  onContainerScroll(event: Event): void {
    const target = event.target as HTMLElement;
    const pos = target.scrollTop + target.clientHeight;
    const max = target.scrollHeight;
    if (pos >= max - 50) {
      this.loadMore();
    }
  }

  private matchesTimeframe(tx: Transaction): boolean {
    const tf = this.timeframeFilter();
    if (tf === 'ALL') return true;

    const dateStr = tx.expenseDate || tx.date;
    if (!dateStr) return true;
    const d = new Date(dateStr);
    const now = new Date();

    if (tf === 'TODAY') {
      return d.getFullYear() === now.getFullYear() &&
             d.getMonth() === now.getMonth() &&
             d.getDate() === now.getDate();
    }

    if (tf === 'THIS_WEEK') {
      const startOfWeek = new Date(now);
      const day = now.getDay();
      const diff = now.getDate() - day + (day === 0 ? -6 : 1);
      startOfWeek.setDate(diff);
      startOfWeek.setHours(0, 0, 0, 0);

      const endOfWeek = new Date(startOfWeek);
      endOfWeek.setDate(startOfWeek.getDate() + 6);
      endOfWeek.setHours(23, 59, 59, 999);

      return d >= startOfWeek && d <= endOfWeek;
    }

    if (tf === 'THIS_MONTH') {
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    }

    if (tf === 'CUSTOM') {
      if (this.customStartDate()) {
        const start = new Date(this.customStartDate());
        start.setHours(0, 0, 0, 0);
        if (d < start) return false;
      }
      if (this.customEndDate()) {
        const end = new Date(this.customEndDate());
        end.setHours(23, 59, 59, 999);
        if (d > end) return false;
      }
      return true;
    }

    return true;
  }

  private sortTransactions(items: Transaction[]): Transaction[] {
    const sort = this.sortOrder();
    return [...items].sort((a, b) => {
      const dateA = new Date(a.expenseDate || a.date).getTime();
      const dateB = new Date(b.expenseDate || b.date).getTime();
      const amtA = Math.abs(a.amount);
      const amtB = Math.abs(b.amount);

      if (sort === 'DATE_DESC') return dateB - dateA;
      if (sort === 'DATE_ASC') return dateA - dateB;
      if (sort === 'AMOUNT_DESC') return amtB - amtA;
      if (sort === 'AMOUNT_ASC') return amtA - amtB;
      return 0;
    });
  }

  // Progress computations
  protected readonly totalMonthSavings = computed(() => {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    return this.transactions()
      .filter(t => {
        const d = new Date(t.expenseDate || t.date);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
      })
      .reduce((sum, t) => sum + t.amount, 0);
  });

  protected readonly goalProgressPercentage = computed(() => {
    const goal = this.monthlySavingsGoal();
    if (goal <= 0) return 0;
    return Math.min(100, Math.round((this.totalMonthSavings() / goal) * 100));
  });

  protected readonly goalReached = signal<boolean>(false);
  private lastGoalPct: number | null = null;

  constructor() {
    // Pulse once when a deposit takes the goal to 100% (not on page load)
    effect(() => {
      if (this.isLoading()) return;
      const pct = this.goalProgressPercentage();
      if (this.lastGoalPct !== null && this.lastGoalPct < 100 && pct >= 100) {
        this.goalReached.set(true);
        setTimeout(() => this.goalReached.set(false), 900);
      }
      this.lastGoalPct = pct;
    });
  }

  ngOnInit(): void {
    if (!this.authService.isAuthenticated()) {
      this.router.navigate(['/login']);
      return;
    }

    this.loadData();
    this.loadGoal();
  }

  loadData(): void {
    this.loadFailed.set(false);
    this.isLoading.set(true);
    this.apiService.getTransactions().subscribe({
      next: (res) => {
        if (res.success) {
          const savingsTxs = res.data.filter(t => t.type === 'SAVINGS');
          this.transactions.set(savingsTxs);
        }
        this.isLoading.set(false);
      },
      error: (err) => {
        console.warn('Failed to load savings transactions:', err); this.loadFailed.set(true);
        this.isLoading.set(false);
      }
    });

    this.apiService.getAccounts(true).subscribe({
      next: (res) => {
        if (res.success) {
          // Names come from every account; pickers offer only the active ones.
          this.allAccounts.set(res.data);
          const active = res.data.filter(a => !a.archivedAt);
          this.accounts.set(active);
          // While an edit form is open the record keeps its own account, even none.
          if (active.length > 0 && !this.accountId && !(this.isSliderOpen() && this.isEditMode())) {
            this.accountId = active[0].id;
          }
        }
      },
      error: (err) => { console.warn('Failed to load accounts:', err); this.loadFailed.set(true); }
    });

    this.apiService.getSavingCategories().subscribe({
      next: (res) => {
        if (res.success) {
          const active = res.data.filter(c => c.isActive);
          this.savingsCategories.set(active);
          if (!this.category && active.length > 0 && !(this.isSliderOpen() && this.isEditMode())) {
            this.category = active[0].name;
          }
        }
      },
      error: () => {}
    });

    this.apiService.getBudgetPlans().subscribe({
      next: (res) => {
        if (res.success) {
          this.budgetPlans.set(res.data);
        }
      }
    });
  }

  loadGoal(): void {
    const userId = this.authService.currentUser()?.id || '';
    if (!userId) return;

    this.apiService.getSavingsGoal().subscribe({
      next: (res) => {
        if (res.success) {
          this.monthlySavingsGoal.set(res.monthlySavingsGoal);
        }
      },
      error: (err) => { console.warn('Failed to load savings goal:', err); this.loadFailed.set(true); }
    });
  }

  /** Try again after a failed load: everything the page shows is loaded again, the goal included. */
  protected retryLoad(): void {
    this.loadData();
    this.loadGoal();
  }

  openGoalModal(): void {
    this.goalError.set(null);
    this.editedGoalAmount = this.monthlySavingsGoal();
    this.isGoalModalOpen.set(true);
  }

  closeGoalModal(): void {
    this.isGoalModalOpen.set(false);
  }

  saveGoal(): void {
    this.goalError.set(null);
    const userId = this.authService.currentUser()?.id || '';
    if (!userId) return;

    const newGoal = Math.max(0, this.editedGoalAmount || 0);
    this.apiService.updateSavingsGoal(newGoal).subscribe({
      next: (res) => {
        if (res.success) {
          this.monthlySavingsGoal.set(res.monthlySavingsGoal);
          this.successMessage.set('Nice job! Your monthly savings goal has been updated.');
          this.closeGoalModal();
        }
      },
      error: (err) => this.goalError.set(err.error?.message || "Couldn't save your goal. Let's try that again.")
    });
  }

  getAccountName(accountId: string | undefined): string {
    if (!accountId) return 'N/A';
    const acc = this.allAccounts().find(a => a.id === accountId);
    return acc ? acc.name : 'Deleted account';
  }

  openCreateSlider(): void {
    this.resetForm();
    this.isEditMode.set(false);
    this.editingTransactionId.set(null);
    this.isSliderOpen.set(true);
  }

  startEdit(tx: Transaction): void {
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.isEditMode.set(true);
    this.editingTransactionId.set(tx.id);
    this.description = tx.description;
    this.amount = Math.abs(tx.amount);
    this.category = tx.category;
    this.accountId = tx.accountId ?? '';
    this.toAccountId = tx.toAccountId ?? '';
    this.isSliderOpen.set(true);
  }

  closeSlider(): void {
    this.isSliderOpen.set(false);
    this.resetForm();
  }

  onSaved(): void {
    this.successMessage.set(this.isEditMode() ? 'Your savings record has been updated!' : 'Got it! Your savings record has been added.');
    this.loadData();
  }

  handleDeleteTransaction(tx: Transaction): void {
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.txToDelete.set(tx);
    this.isDeleteModalOpen.set(true);
  }

  executeDelete(): void {
    const tx = this.txToDelete();
    if (!tx) return;

    this.isLoading.set(true);
    this.http.delete(`${this.apiService.apiUrl}/transactions/${tx.id}`).subscribe({
      next: () => {
        this.isLoading.set(false);
        this.successMessage.set('Savings transaction deleted successfully.');
        this.closeDeleteModal();
        this.loadData();
      },
      error: (err) => {
        this.isLoading.set(false);
        this.errorMessage.set(err.error?.message || "Failed to delete the transaction. Let's try that again.");
        this.closeDeleteModal();
      }
    });
  }

  closeDeleteModal(): void {
    this.isDeleteModalOpen.set(false);
    this.txToDelete.set(null);
  }

  toggleSelect(id: string): void {
    this.selectedIds.update(set => {
      const newSet = new Set(set);
      if (newSet.has(id)) {
        newSet.delete(id);
      } else {
        newSet.add(id);
      }
      return newSet;
    });
  }

  toggleSelectAll(): void {
    const currentIds = this.filteredTransactions().map(t => t.id);
    const allSelected = this.isAllSelected();
    this.selectedIds.update(set => {
      const newSet = new Set(set);
      if (allSelected) {
        currentIds.forEach(id => newSet.delete(id));
      } else {
        currentIds.forEach(id => newSet.add(id));
      }
      return newSet;
    });
  }

  handleBulkDelete(): void {
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.isBulkDeleteModalOpen.set(true);
  }

  executeBulkDelete(): void {
    const ids = Array.from(this.selectedIds());
    if (ids.length === 0) return;

    this.isLoading.set(true);
    this.http.post(`${this.apiService.apiUrl}/transactions/bulk-delete`, { ids }).subscribe({
      next: () => {
        this.isLoading.set(false);
        this.successMessage.set('All selected savings transactions have been deleted.');
        this.closeBulkDeleteModal();
        this.selectedIds.set(new Set());
        this.loadData();
      },
      error: (err) => {
        this.isLoading.set(false);
        this.errorMessage.set(err.error?.message || "Failed to delete the selected savings transactions. Let's try that again.");
        this.closeBulkDeleteModal();
      }
    });
  }

  closeBulkDeleteModal(): void {
    this.isBulkDeleteModalOpen.set(false);
  }

  resetForm(): void {
    this.description = '';
    this.amount = null;
    if (this.savingsCategories().length > 0) {
      this.category = this.savingsCategories()[0].name;
    }
    if (this.accounts().length > 0) {
      this.accountId = this.accounts()[0].id;
    }
    this.toAccountId = '';
    this.isEditMode.set(false);
    this.editingTransactionId.set(null);
  }

  openResetModal(): void {
    this.isResetModalOpen.set(true);
  }

  closeResetModal(): void {
    this.isResetModalOpen.set(false);
  }
}

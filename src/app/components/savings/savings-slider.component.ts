import { newRequestId } from '../../shared/request-id';
import { Component, Input, Output, EventEmitter, inject, signal, OnChanges, SimpleChanges } from '@angular/core';
import { DialogDirective } from '../../shared/dialog.directive';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MaskedAmountPipe } from '../../shared/masked-amount.pipe';
import { ApiService, RefSavingCategory, Account, BudgetPlan } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';

@Component({
  selector: 'app-savings-slider',
  standalone: true,
  imports: [DialogDirective, FormsModule, MaskedAmountPipe],
  templateUrl: './savings-slider.component.html'
})
export class SavingsSliderComponent implements OnChanges {
  private apiService = inject(ApiService);
  private authService = inject(AuthService);
  private http = inject(HttpClient);

  @Input() isOpen = false;
  @Input() isEditMode = false;
  @Input() editingId: string | null = null;
  @Input() accounts: Account[] = [];

  @Input() description = '';
  @Input() amount: number | null = null;
  @Input() category = '';
  @Input() accountId = '';
  @Input() toAccountId = '';

  @Output() close = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();
  /** The first save of this request went through with other details: the page should reload so that record shows. */
  @Output() stale = new EventEmitter<void>();

  protected savingsCategories = signal<RefSavingCategory[]>([]);
  protected readonly isLoading = signal<boolean>(false);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly fieldErrors = signal<Record<string, string>>({});

  private showFieldErrors(errors: Record<string, string>): void {
    this.fieldErrors.set(errors);
    this.errorMessage.set('Fix the highlighted fields to continue.');
    const first = Object.keys(errors).sort()[0];
    setTimeout(() => document.getElementById('savings-slider-' + first)?.focus());
  }

  protected localDescription = '';
  protected localAmount: number | null = null;
  protected localCategory = '';
  protected localAccountId = '';
  protected localToAccountId = '';

  /** One ID per new record, kept across retries so a repeated save cannot create a second record. */
  private requestId: string | null = null;

  private fillEmptyChoices(): void {
    if (!this.localCategory && this.savingsCategories().length > 0) this.localCategory = this.savingsCategories()[0].name;
    if (!this.localAccountId && this.accounts.length > 0) this.localAccountId = this.accounts[0].id;
    if (!this.localToAccountId && this.accounts.length > 0) this.localToAccountId = this.accounts.length > 1 ? this.accounts[1].id : this.accounts[0].id;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.isOpen) return;
    if (!changes['isOpen'] && !changes['editingId']) {
      // Lists that arrive while the form is open only fill empty choices. What the person typed stays.
      if (!this.isEditMode) this.fillEmptyChoices();
      return;
    }
    if ((changes['isOpen']?.currentValue === true || !this.requestId) && !this.isEditMode) this.requestId = newRequestId();
    this.localDescription = this.description;
    this.localAmount = this.amount;
    // An edited record keeps its category, even a blank one.
    this.localCategory = this.isEditMode ? this.category : (this.category || (this.savingsCategories().length > 0 ? this.savingsCategories()[0].name : ''));
    // An edited record keeps exactly the accounts it has, even none: never swap in the first account.
    this.localAccountId = this.isEditMode ? this.accountId : (this.accountId || (this.accounts.length > 0 ? this.accounts[0].id : ''));
    this.localToAccountId = this.isEditMode
      ? this.toAccountId
      : (this.toAccountId || (this.accounts.length > 1 ? this.accounts[1].id : (this.accounts.length > 0 ? this.accounts[0].id : '')));
    this.errorMessage.set(null);
    this.fieldErrors.set({});
  }

  constructor() {
    this.loadCategories();
  }

  loadCategories(): void {
    this.apiService.getSavingCategories().subscribe({
      next: (res) => {
        if (res.success) {
          const active = res.data.filter(c => c.isActive);
          this.savingsCategories.set(active);
          if (!this.localCategory && active.length > 0 && !this.isEditMode) {
            this.localCategory = active[0].name;
          }
        }
      }
    });
  }

  onSubmit(): void {
    const errors: Record<string, string> = {};
    if (!this.localDescription) errors['f1'] = 'Enter a title.';
    if (!this.localAmount) errors['f2'] = 'Enter an amount above 0.';
    if (!this.localCategory && !(this.isEditMode && !this.category)) errors['f3'] = 'Choose a category.';
    // An edit that keeps the stored accounts (even none) is not asked to choose again: the server checks what changed.
    const accountsUnchanged = this.isEditMode && this.localAccountId === this.accountId && this.localToAccountId === this.toAccountId;
    if (!accountsUnchanged) {
      if (!this.localAccountId) errors['f4'] = 'Choose a source account.';
      if (!this.localToAccountId) errors['f5'] = 'Choose a destination account.';
      if (!errors['f5'] && this.localAccountId === this.localToAccountId) errors['f5'] = 'Choose a different account from the source.';
    }
    if (Object.keys(errors).length) {
      this.showFieldErrors(errors);
      return;
    }

    const sourceAcc = this.accounts.find(a => a.id === this.localAccountId);
    // When editing with the same source account, the old amount is already taken out of that balance.
    const sameSourceAsSaved = this.isEditMode && this.localAccountId === this.accountId;
    const availableBalance = (sourceAcc ? sourceAcc.balance : 0) + (sameSourceAsSaved ? Math.abs(this.amount ?? 0) : 0);

    // A card may go further into debt, and an edit that changes neither amount nor source moves no money out. The server still checks.
    const unchangedMoney = this.isEditMode && sameSourceAsSaved && Math.abs(this.localAmount ?? 0) === Math.abs(this.amount ?? 0);
    if (sourceAcc?.type !== 'CREDIT' && !unchangedMoney && Math.abs(this.localAmount ?? 0) > availableBalance) {
      const accName = sourceAcc ? sourceAcc.name : 'Selected Source Account';
      const formattedBal = availableBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      this.showFieldErrors({ f2: `${accName} has only ₱${formattedBal} available.` });
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set(null);
      this.fieldErrors.set({});

    const payload = {
      description: this.localDescription,
      amount: Math.abs(this.localAmount ?? 0),
      type: 'SAVINGS',
      category: this.localCategory,
      accountId: this.localAccountId,
      toAccountId: this.localToAccountId
    };

    if (this.isEditMode && this.editingId) {
      this.http.put(`${this.apiService.apiUrl}/transactions/${this.editingId}`, payload).subscribe({
        next: () => {
          this.isLoading.set(false);
          this.saved.emit();
          this.close.emit();
          this.clearForm();
        },
        error: (err) => {
          this.isLoading.set(false);
          this.errorMessage.set(err.error?.message || "Failed to update the savings transaction. Let's try that again.");
        }
      });
    } else {
      this.http.post(`${this.apiService.apiUrl}/transactions`, { ...payload, clientRequestId: this.requestId }).subscribe({
        next: () => {
          this.requestId = null;
          this.isLoading.set(false);
          this.saved.emit();
          this.close.emit();
          this.clearForm();
        },
        error: (err) => {
          this.isLoading.set(false);
          this.errorMessage.set(err.error?.message || "Failed to record the savings transaction. Let's try that again.");
          if (err.error?.code === 'REQUEST_ID_REUSED') this.stale.emit();
        }
      });
    }
  }

  clearForm(): void {
    this.localDescription = '';
    this.localAmount = null;
    if (this.savingsCategories().length > 0) {
      this.localCategory = this.savingsCategories()[0].name;
    }
    if (this.accounts.length > 0) {
      this.localAccountId = this.accounts[0].id;
      this.localToAccountId = this.accounts.length > 1 ? this.accounts[1].id : this.accounts[0].id;
    }
  }

  onClose(): void {
    this.close.emit();
  }
}

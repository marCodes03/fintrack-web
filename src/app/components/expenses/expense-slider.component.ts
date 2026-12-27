import { newRequestId } from '../../shared/request-id';
import { toLocalDate } from '../../shared/local-date';
import { Component, Input, Output, EventEmitter, inject, signal, OnChanges, SimpleChanges } from '@angular/core';
import { DialogDirective } from '../../shared/dialog.directive';
import { HttpClient } from '@angular/common/http';
import { MaskedAmountPipe } from '../../shared/masked-amount.pipe';
import { FormsModule } from '@angular/forms';
import { ApiService, Account, RefExpenseCategory, BudgetPlan } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';

@Component({
  selector: 'app-expense-slider',
  standalone: true,
  imports: [DialogDirective, FormsModule, MaskedAmountPipe],
  templateUrl: './expense-slider.component.html'
})
export class ExpenseSliderComponent implements OnChanges {
  private apiService = inject(ApiService);
  private authService = inject(AuthService);
  private http = inject(HttpClient);

  @Input() isOpen = false;
  @Input() accounts: Account[] = [];
  @Input() categories: RefExpenseCategory[] = [];
  @Input() isEditMode = false;
  @Input() editingId: string | null = null;

  @Input() description = '';
  @Input() amount: number | null = null;
  @Input() category = '';
  @Input() accountId = '';
  @Input() expenseType: 'FIXED' | 'VARIABLE' = 'VARIABLE';
  @Input() expenseDate: string = toLocalDate();

  @Output() close = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();
  /** The first save of this request went through with other details: the page should reload so that record shows. */
  @Output() stale = new EventEmitter<void>();

  protected localDescription = '';
  protected localAmount: number | null = null;
  protected localCategory = '';
  protected localAccountId = '';
  protected localExpenseType: 'FIXED' | 'VARIABLE' = 'VARIABLE';
  protected localExpenseDate = '';

  protected readonly isLoading = signal<boolean>(false);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly fieldErrors = signal<Record<string, string>>({});

  private showFieldErrors(errors: Record<string, string>): void {
    this.fieldErrors.set(errors);
    this.errorMessage.set('Fix the highlighted fields to continue.');
    const first = Object.keys(errors).sort()[0];
    setTimeout(() => document.getElementById('expense-slider-' + first)?.focus());
  }

  /** One ID per new record, kept across retries so a repeated save cannot create a second record. */
  private requestId: string | null = null;

  private fillEmptyChoices(): void {
    if (!this.localCategory && this.categories.length > 0) this.localCategory = this.categories[0].name;
    if (!this.localAccountId && this.accounts.length > 0) this.localAccountId = this.accounts[0].id;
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
    this.localCategory = this.isEditMode ? this.category : (this.category || (this.categories.length > 0 ? this.categories[0].name : ''));
    // An edited record keeps exactly the account it has, even none: never swap in the first account.
    this.localAccountId = this.isEditMode ? this.accountId : (this.accountId || (this.accounts.length > 0 ? this.accounts[0].id : ''));
    this.localExpenseType = this.expenseType;
    this.localExpenseDate = this.expenseDate || toLocalDate();
    this.errorMessage.set(null);
    this.fieldErrors.set({});
  }

  onSubmit(): void {
    const errors: Record<string, string> = {};
    if (!this.localDescription) errors['f1'] = 'Enter a title.';
    if (!this.localAmount) errors['f2'] = 'Enter an amount above 0.';
    if (!this.localCategory && !(this.isEditMode && !this.category)) errors['f3'] = 'Choose a category.';
    if (!this.localAccountId && !(this.isEditMode && !this.accountId)) errors['f4'] = 'Choose the account you paid from.';
    if (Object.keys(errors).length) {
      this.showFieldErrors(errors);
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set(null);
      this.fieldErrors.set({});

    const payload = {
      description: this.localDescription,
      amount: Math.abs(this.localAmount ?? 0),
      type: 'EXPENSE',
      expenseType: this.localExpenseType,
      category: this.localCategory,
      accountId: this.localAccountId,
      expenseDate: this.localExpenseDate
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
          this.errorMessage.set(err.error?.message || "Failed to update the expense transaction. Let's try that again.");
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
          this.errorMessage.set(err.error?.message || "Failed to record the expense. Let's try that again.");
          if (err.error?.code === 'REQUEST_ID_REUSED') this.stale.emit();
        }
      });
    }
  }

  clearForm(): void {
    this.localDescription = '';
    this.localAmount = null;
    this.localExpenseType = 'VARIABLE';
    if (this.categories.length > 0) {
      this.localCategory = this.categories[0].name;
    }
    if (this.accounts.length > 0) {
      this.localAccountId = this.accounts[0].id;
    }
  }

  onClose(): void {
    this.close.emit();
  }
}

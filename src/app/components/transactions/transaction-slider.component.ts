import { newRequestId } from '../../shared/request-id';
import { toLocalDate } from '../../shared/local-date';
import { Component, Input, Output, EventEmitter, inject, signal, OnChanges, SimpleChanges } from '@angular/core';
import { DialogDirective } from '../../shared/dialog.directive';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MaskedAmountPipe } from '../../shared/masked-amount.pipe';
import { ApiService, Account } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';

@Component({
  selector: 'app-transaction-slider',
  standalone: true,
  imports: [DialogDirective, FormsModule, MaskedAmountPipe],
  templateUrl: './transaction-slider.component.html'
})
export class TransactionSliderComponent implements OnChanges {
  private apiService = inject(ApiService);
  private authService = inject(AuthService);
  private http = inject(HttpClient);

  @Input() isOpen = false;
  @Input() accounts: Account[] = [];

  private _isEditMode = false;
  @Input()
  set isEditMode(value: boolean) {
    this._isEditMode = value;
  }
  get isEditMode(): boolean {
    return this._isEditMode;
  }

  private _editingId: string | null = null;
  @Input()
  set editingId(value: string | null) {
    this._editingId = value;
  }
  get editingId(): string | null {
    return this._editingId;
  }

  @Input() type: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'SAVINGS' = 'EXPENSE';
  @Input() expenseType: 'FIXED' | 'VARIABLE' = 'VARIABLE';
  @Input() description = '';
  @Input() amount: number | null = null;
  @Input() category = '';
  @Input() accountId = '';
  @Input() toAccountId = '';
  @Input() transferFee: number = 0;
  @Input() expenseDate = toLocalDate();

  @Output() close = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();
  /** The first save of this request went through with other details: the page should reload so that record shows. */
  @Output() stale = new EventEmitter<void>();

  protected incomeCategories = signal<any[]>([]);
  protected expenseCategories = signal<any[]>([]);
  protected savingCategories = signal<any[]>([]);

  protected localType: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'SAVINGS' = 'EXPENSE';
  protected localExpenseType: 'FIXED' | 'VARIABLE' = 'VARIABLE';
  protected localDescription = '';
  protected localAmount: number | null = null;
  protected localCategory = '';
  protected localAccountId = '';
  protected localToAccountId = '';
  protected localTransferFee = 0;
  protected localExpenseDate = '';

  protected readonly isLoading = signal<boolean>(false);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly fieldErrors = signal<Record<string, string>>({});

  private showFieldErrors(errors: Record<string, string>): void {
    this.fieldErrors.set(errors);
    this.errorMessage.set('Fix the highlighted fields to continue.');
    const first = Object.keys(errors).sort()[0];
    setTimeout(() => document.getElementById('transaction-slider-' + first)?.focus());
  }

  /** One ID per new record, kept across retries so a repeated save cannot create a second record. */
  private requestId: string | null = null;

  private fillEmptyChoices(): void {
    if (!this.localAccountId && this.accounts.length > 0) this.localAccountId = this.accounts[0].id;
    if (!this.localToAccountId && this.accounts.length > 0) this.localToAccountId = this.accounts.length > 1 ? this.accounts[1].id : this.accounts[0].id;
    this.updateDefaultCategory();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.isOpen) return;
    if (!changes['isOpen'] && !changes['editingId']) {
      // Lists that arrive while the form is open only fill empty choices. What the person typed stays.
      if (!this.isEditMode) this.fillEmptyChoices();
      return;
    }
    if ((changes['isOpen']?.currentValue === true || !this.requestId) && !this.isEditMode) this.requestId = newRequestId();
    this.localType = this.type;
    this.localExpenseType = this.expenseType;
    this.localDescription = this.description;
    this.localAmount = this.amount;
    this.localCategory = this.category;
    // An edited record keeps exactly the accounts it has, even none: never swap in the first account.
    this.localAccountId = this.isEditMode ? this.accountId : (this.accountId || (this.accounts.length > 0 ? this.accounts[0].id : ''));
    this.localToAccountId = this.isEditMode
      ? this.toAccountId
      : (this.toAccountId || (this.accounts.length > 1 ? this.accounts[1].id : (this.accounts.length > 0 ? this.accounts[0].id : '')));
    this.localTransferFee = this.transferFee;
    this.localExpenseDate = this.expenseDate || toLocalDate();
    this.updateDefaultCategory();
    this.errorMessage.set(null);
    this.fieldErrors.set({});
  }

  constructor() {
    this.loadCategories();
  }

  loadCategories(): void {
    this.apiService.getIncomeCategories().subscribe({
      next: (res) => {
        if (res.success) {
          const active = res.data.filter(c => c.isActive);
          this.incomeCategories.set(active);
          this.updateDefaultCategory();
        }
      }
    });

    this.apiService.getExpenseCategories().subscribe({
      next: (res) => {
        if (res.success) {
          const active = res.data.filter(c => c.isActive);
          this.expenseCategories.set(active);
          this.updateDefaultCategory();
        }
      }
    });

    this.apiService.getSavingCategories().subscribe({
      next: (res) => {
        if (res.success) {
          this.savingCategories.set(res.data.filter(c => c.isActive));
          this.updateDefaultCategory();
        }
      }
    });
  }

  updateDefaultCategory(): void {
    // An edited record keeps its category, even a blank one.
    if (this.localCategory || this.isEditMode) return;
    if (this.localType === 'INCOME' && this.incomeCategories().length > 0) {
      this.localCategory = this.incomeCategories()[0].name;
    } else if (this.localType === 'EXPENSE' && this.expenseCategories().length > 0) {
      this.localCategory = this.expenseCategories()[0].name;
    } else if (this.localType === 'SAVINGS' && this.savingCategories().length > 0) {
      this.localCategory = this.savingCategories()[0].name;
    } else if (this.localType === 'TRANSFER') {
      this.localCategory = 'Transfer';
    }
  }

  /** TRANSFER and SAVINGS both move money from one account to another. */
  protected get movesBetweenAccounts(): boolean {
    return this.localType === 'TRANSFER' || this.localType === 'SAVINGS';
  }

  onTypeChange(): void {
    this.localCategory = '';
    this.updateDefaultCategory();
  }

  onSubmit(): void {
    const errors: Record<string, string> = {};
    if (!this.localDescription) errors['f2'] = 'Enter a title.';
    if (!this.localAmount) errors['f3'] = 'Enter an amount above 0.';
    // An edit that keeps the stored accounts (even none) is not asked to choose again: the server checks what changed.
    const accountsUnchanged = this.isEditMode && this.localAccountId === this.accountId && this.localToAccountId === this.toAccountId;
    if (!this.localAccountId && !accountsUnchanged) errors['f5'] = 'Choose an account.';
    if (this.movesBetweenAccounts && !accountsUnchanged && (!this.localToAccountId || this.localAccountId === this.localToAccountId)) errors['f6'] = 'Choose two different accounts.';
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
      type: this.localType,
      expenseType: this.localType === 'EXPENSE' ? this.localExpenseType : null,
      category: this.localType === 'TRANSFER' ? 'Transfer' : this.localCategory,
      accountId: this.localAccountId,
      toAccountId: this.movesBetweenAccounts ? this.localToAccountId : null,
      transferFee: this.localType === 'TRANSFER' ? (this.localTransferFee || 0) : 0,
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
          this.errorMessage.set(err.error?.message || "Failed to update the transaction. Let's try that again.");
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
          this.errorMessage.set(err.error?.message || "Failed to record the transaction. Let's try that again.");
          if (err.error?.code === 'REQUEST_ID_REUSED') this.stale.emit();
        }
      });
    }
  }

  clearForm(): void {
    this.localDescription = '';
    this.localAmount = null;
    this.localTransferFee = 0;
    this.localExpenseType = 'VARIABLE';
    this.updateDefaultCategory();
  }

  onClose(): void {
    this.close.emit();
  }
}

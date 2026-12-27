import { Component, Input, Output, EventEmitter, inject, signal, OnChanges, SimpleChanges } from '@angular/core';
import { DialogDirective } from '../../shared/dialog.directive';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ApiService, RefAccountType } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';
import { AmountComponent } from '../../shared/amount.component';

@Component({
  selector: 'app-account-slider',
  standalone: true,
  imports: [DialogDirective, FormsModule, AmountComponent],
  templateUrl: './account-slider.component.html'
})
export class AccountSliderComponent implements OnChanges {
  private apiService = inject(ApiService);
  private authService = inject(AuthService);
  private http = inject(HttpClient);

  @Input() isOpen = false;
  @Input() isEditMode = false;
  @Input() editingId: string | null = null;
  @Input() accountTypes: RefAccountType[] = [];

  @Input() name = '';
  @Input() type = 'CASH';
  @Input() balance: number | null = null;

  @Output() close = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();
  /** The balance changed on the server since this form opened: the page should reload the accounts. */
  @Output() stale = new EventEmitter<void>();

  protected localName = '';
  protected localType = 'CASH';
  protected localBalance: number | null = null;

  protected readonly isLoading = signal<boolean>(false);
  /** Set when the server says the balance moved: the form then shows the current one under the field. */
  protected readonly balanceMoved = signal<boolean>(false);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly fieldErrors = signal<Record<string, string>>({});

  private showFieldErrors(errors: Record<string, string>): void {
    this.fieldErrors.set(errors);
    this.errorMessage.set('Fix the highlighted fields to continue.');
    const first = Object.keys(errors).sort()[0];
    setTimeout(() => document.getElementById('account-slider-' + first)?.focus());
  }

  /** The stored balance the person last saw in this form. Only this may be sent as expectedBalance. */
  private seenBalance: number | null = null;
  private awaitingReload = false;

  ngOnChanges(changes: SimpleChanges): void {
    if (this.isOpen && this.awaitingReload && changes['balance'] && !changes['isOpen'] && !changes['editingId']) {
      this.awaitingReload = false;
      this.seenBalance = this.balance;
      this.balanceMoved.set(true);
    }
    // Only a new open or another account resets the form. Reloaded balances must not erase what the person typed.
    if (this.isOpen && (changes['isOpen'] || changes['editingId'])) {
      this.balanceMoved.set(false);
      this.awaitingReload = false;
      this.seenBalance = this.balance;
      this.localName = this.name;
      this.localType = this.type;
      // Cards are stored as a negative balance but shown as the amount owed
      this.localBalance = this.type === 'CREDIT' && this.balance !== null ? 0 - this.balance : this.balance;
      this.errorMessage.set(null);
      this.fieldErrors.set({});
    }
  }

  onSubmit(): void {
    const errors: Record<string, string> = {};
    if (!this.localName.trim()) errors['f1'] = 'Enter an account name.';
    if (Object.keys(errors).length) {
      this.showFieldErrors(errors);
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set(null);
      this.fieldErrors.set({});

    const entered = this.localBalance || 0;
    const signed = this.localType === 'CREDIT' ? 0 - entered : entered;

    if (this.isEditMode && this.editingId) {
      // Send the balance only when the person changed it, with the one they saw as expectedBalance.
      // A rename alone must never move money or record an adjustment.
      const stored = this.seenBalance ?? 0;
      const payload: { name: string; type: string; balance?: number; expectedBalance?: number } = {
        name: this.localName.trim(),
        type: this.localType
      };
      if (Math.round(signed * 100) !== Math.round(stored * 100)) {
        payload.balance = signed;
        // Old balances can carry float dust such as 0.30000000000000004: send exact centavos.
        payload.expectedBalance = Math.round(stored * 100) / 100;
      }
      this.http.put(`${this.apiService.apiUrl}/accounts/${this.editingId}`, payload).subscribe({
        next: () => {
          this.isLoading.set(false);
          this.saved.emit();
          this.close.emit();
        },
        error: (err) => {
          this.isLoading.set(false);
          this.errorMessage.set(err.error?.message || "Failed to save account details. Let's try that again.");
          // The balance moved since the form opened: reload the accounts so the next try starts from the real number.
          if (err.error?.code === 'BALANCE_CHANGED') {
            if (this.balance !== null && Math.round(this.balance * 100) !== Math.round((this.seenBalance ?? 0) * 100)) {
              // The page already holds a newer balance than the one the person saw: show it now.
              // Waiting would hang, because a reload with the same value changes no input.
              this.seenBalance = this.balance;
              this.balanceMoved.set(true);
            } else {
              this.awaitingReload = true;
            }
            this.stale.emit();
          }
        }
      });
    } else {
      const payload = { name: this.localName.trim(), type: this.localType, balance: signed, currency: 'PHP' };
      this.http.post(`${this.apiService.apiUrl}/accounts`, payload).subscribe({
        next: () => {
          this.isLoading.set(false);
          this.saved.emit();
          this.close.emit();
        },
        error: (err) => {
          this.isLoading.set(false);
          this.errorMessage.set(err.error?.message || "Failed to create account. Let's try that again.");
        }
      });
    }
  }

  onClose(): void {
    this.close.emit();
  }

  clearForm(): void {
    this.localName = '';
    this.localType = 'CASH';
    this.localBalance = null;
    this.errorMessage.set(null);
      this.fieldErrors.set({});
  }
}

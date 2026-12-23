import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { IconComponent } from '../components/icon/icon.component';

/** Shown instead of totals and lists when a page's main request fails, so a failed load never looks like an empty account. */
@Component({
  selector: 'app-load-error',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div role="alert" class="p-4 rounded-xl bg-accent-rose/10 border border-accent-rose/25 text-accent-rose text-sm flex flex-wrap items-center justify-between gap-3">
      <span class="flex items-center gap-2"><app-icon name="alert"/><span>{{ message() }}</span></span>
      <button type="button" (click)="retry.emit()"
        class="min-h-11 px-4 rounded-xl border border-accent-rose/40 text-accent-rose font-bold text-sm hover:bg-accent-rose/10 transition-[color,background-color,border-color]">
        Try again
      </button>
    </div>
  `
})
export class LoadErrorComponent {
  readonly message = input<string>("We couldn't load your data.");
  readonly retry = output<void>();
}

import {
  Component,
  ChangeDetectionStrategy,
  HostListener,
  OnDestroy,
  ViewChild,
  input,
  output,
  signal,
  ElementRef,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TruncateTextComponent } from '../truncate-text/truncate-text.component';
import {
  computeMultiSelectDropdownPosition,
  MultiSelectDropdownPosition,
  VerticalBounds,
} from './multi-select.utils';

export interface MultiSelectOption {
  value: string;
  label: string;
  selected?: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-multi-select',
  standalone: true,
  imports: [CommonModule, FormsModule, TruncateTextComponent],
  template: `
    <div class="relative w-full">
      @if (label()) {
        <label [for]="id" class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-200">
          {{ label() }}
          @if (required()) {
            <span class="text-danger">*</span>
          }
        </label>
      }

      <div
        #triggerRef
        (click)="toggleDropdown()"
        [class]="getDropdownClasses()"
        [attr.id]="id"
        [attr.aria-expanded]="isOpen()"
      >
        <div class="flex items-center justify-between">
          <app-truncate-text [text]="selectedCount() > 0 ? (selectedCount() + ' ' + (selectedCount() === 1 ? 'option' : 'options') + ' selected') : (placeholder() || 'Select options')" />
          <svg class="w-4 h-4 text-gray-400 transition-transform dark:text-gray-500" [class.rotate-180]="isOpen()" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
          </svg>
        </div>
      </div>

      @if (isOpen() && dropdownPosition(); as pos) {
        <div
          #dropdownRef
          class="fixed z-[60] bg-white border border-gray-300 rounded-lg shadow-lg dark:bg-gray-800 dark:border-gray-700 overflow-y-auto overscroll-contain"
          [style.left.px]="pos.left"
          [style.width.px]="pos.width"
          [style.top.px]="pos.top"
          [style.bottom.px]="pos.bottom"
          [style.max-height.px]="pos.maxHeight"
        >
          <div class="p-2 border-b border-gray-200 dark:border-gray-700">
            <label class="flex items-center gap-2 px-2 py-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded cursor-pointer">
              <input
                type="checkbox"
                [ngModel]="allSelected()"
                (ngModelChange)="toggleAll($event)"
                class="rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:bg-gray-700 dark:border-gray-600"
              />
              <span class="text-sm font-medium text-gray-700 dark:text-gray-200">Select All</span>
            </label>
          </div>
          @for (option of options(); track option.value) {
            <label class="flex items-center gap-2 px-3 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer">
              <input
                type="checkbox"
                [(ngModel)]="option.selected"
                (ngModelChange)="onOptionChange()"
                class="rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:bg-gray-700 dark:border-gray-600"
              />
              <span class="text-sm text-gray-700 dark:text-gray-200">{{ option.label }}</span>
            </label>
          }
          @if (options().length === 0) {
            <p class="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">No options available</p>
          }
        </div>
      }

      @if (error()) {
        <p class="mt-1 text-sm text-danger">{{ error() }}</p>
      }
    </div>
  `
})
export class MultiSelectComponent implements OnDestroy {
  private readonly elementRef = inject(ElementRef<HTMLElement>);

  @ViewChild('triggerRef') private triggerRef?: ElementRef<HTMLElement>;
  @ViewChild('dropdownRef') private dropdownRef?: ElementRef<HTMLElement>;

  id = `multi-select-${Math.random().toString(36).substr(2, 9)}`;
  isOpen = signal(false);
  dropdownPosition = signal<MultiSelectDropdownPosition | null>(null);

  options = input.required<MultiSelectOption[]>();
  label = input('');
  placeholder = input('');
  required = input(false);
  disabled = input(false);
  error = input('');

  selectionChange = output<string[]>();

  private listenersAttached = false;

  private readonly handleScroll = (event: Event): void => {
    if (!this.isOpen()) return;
    const target = event.target as Node | null;
    if (target && this.dropdownRef?.nativeElement.contains(target)) {
      return;
    }
    this.updateDropdownPosition();
  };

  private readonly handleResize = (): void => {
    if (!this.isOpen()) return;
    this.updateDropdownPosition();
  };

  ngOnDestroy(): void {
    this.detachPositionListeners();
  }

  allSelected() {
    const opts = this.options();
    return opts.length > 0 && opts.every((opt) => opt.selected);
  }

  selectedCount() {
    return this.options().filter((opt) => opt.selected).length;
  }

  getDropdownText() {
    if (this.selectedCount() > 0) {
      return `${this.selectedCount()} ${this.selectedCount() === 1 ? 'option' : 'options'} selected`;
    } else if (this.placeholder()) {
      return this.placeholder();
    } else {
      return 'Select options';
    }
  }

  toggleDropdown() {
    if (this.disabled()) return;
    this.setOpen(!this.isOpen());
  }

  toggleAll(selected: boolean) {
    this.options().forEach((opt) => {
      opt.selected = selected;
    });
    this.emitSelection();
  }

  onOptionChange() {
    this.emitSelection();
  }

  emitSelection() {
    const selected = this.options()
      .filter((opt) => opt.selected)
      .map((opt) => opt.value);
    this.selectionChange.emit(selected);
  }

  getDropdownClasses() {
    const base = 'block w-full px-3 py-2 border rounded-lg shadow-sm bg-white focus:outline-none transition-colors cursor-pointer min-h-[42px] flex items-center dark:bg-gray-900 dark:text-gray-100 dark:border-gray-700';
    const errorClass = this.error()
      ? 'border-danger-border'
      : 'border-gray-300 dark:border-gray-700';
    const disabledClass = this.disabled() ? 'bg-gray-100 cursor-not-allowed dark:bg-gray-800' : 'hover:border-gray-400 dark:hover:border-gray-600';

    return `${base} ${errorClass} ${disabledClass}`;
  }

  @HostListener('document:click', ['$event'])
  closeDropdown(event: MouseEvent) {
    const target = event.target as Node | null;
    if (this.isOpen() && target && !this.elementRef.nativeElement.contains(target)) {
      this.setOpen(false);
    }
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    if (this.isOpen()) {
      this.setOpen(false);
    }
  }

  private setOpen(open: boolean): void {
    if (open) {
      this.isOpen.set(true);
      this.updateDropdownPosition();
      if (this.isOpen()) {
        this.attachPositionListeners();
      }
    } else {
      this.isOpen.set(false);
      this.dropdownPosition.set(null);
      this.detachPositionListeners();
    }
  }

  private updateDropdownPosition(): void {
    const triggerEl = this.triggerRef?.nativeElement;
    if (!triggerEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const boundaryRect = this.getClippingBoundaryRect(triggerEl);
    const position = computeMultiSelectDropdownPosition({
      triggerRect,
      viewport: {
        width: window.innerWidth || document.documentElement.clientWidth,
        height: window.innerHeight || document.documentElement.clientHeight,
      },
      boundaryRect,
      optionCount: this.options().length,
    });

    if (position.hidden) {
      this.setOpen(false);
      return;
    }

    this.dropdownPosition.set(position);
  }

  private getClippingBoundaryRect(element: HTMLElement): VerticalBounds | null {
    let boundary: VerticalBounds | null = null;
    let current = element.parentElement;

    while (
      current &&
      current !== document.body &&
      current !== document.documentElement
    ) {
      const style = window.getComputedStyle(current);
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
        const rect = current.getBoundingClientRect();
        boundary = boundary
          ? {
              top: Math.max(boundary.top, rect.top),
              bottom: Math.min(boundary.bottom, rect.bottom),
            }
          : { top: rect.top, bottom: rect.bottom };
      }
      current = current.parentElement;
    }

    return boundary;
  }

  private attachPositionListeners(): void {
    if (this.listenersAttached) return;
    window.addEventListener('scroll', this.handleScroll, {
      capture: true,
      passive: true,
    });
    window.addEventListener('resize', this.handleResize, { passive: true });
    this.listenersAttached = true;
  }

  private detachPositionListeners(): void {
    if (!this.listenersAttached) return;
    window.removeEventListener('scroll', this.handleScroll, true);
    window.removeEventListener('resize', this.handleResize);
    this.listenersAttached = false;
  }
}

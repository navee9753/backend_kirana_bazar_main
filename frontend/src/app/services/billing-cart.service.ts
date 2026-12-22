import { Injectable, computed, signal } from '@angular/core';

export interface BillingCartItem {
  productId: number;
  name: string;
  unitPrice: number;
  qty: number;
}

@Injectable({ providedIn: 'root' })
export class BillingCartService {
  private readonly storageKey = 'kirana-billing-scan-cart';
  readonly items = signal<BillingCartItem[]>(this.restore());
  readonly total = computed(() => this.items().reduce((sum, item) => sum + item.unitPrice * item.qty, 0));
  readonly itemCount = computed(() => this.items().reduce((sum, item) => sum + item.qty, 0));

  add(item: Omit<BillingCartItem, 'qty'>): BillingCartItem {
    const current = this.items();
    const existing = current.find((entry) => entry.productId === item.productId);
    const next = existing
      ? current.map((entry) => entry.productId === item.productId ? { ...entry, qty: entry.qty + 1 } : entry)
      : [...current, { ...item, qty: 1 }];
    this.update(next);
    return next.find((entry) => entry.productId === item.productId)!;
  }

  increment(productId: number): void {
    this.update(this.items().map((item) => item.productId === productId ? { ...item, qty: item.qty + 1 } : item));
  }

  decrement(productId: number): void {
    this.update(this.items()
      .map((item) => item.productId === productId ? { ...item, qty: item.qty - 1 } : item)
      .filter((item) => item.qty > 0));
  }

  remove(productId: number): void {
    this.update(this.items().filter((item) => item.productId !== productId));
  }

  clear(): void {
    this.update([]);
  }

  private update(items: BillingCartItem[]): void {
    this.items.set(items);
    try {
      sessionStorage.setItem(this.storageKey, JSON.stringify(items));
    } catch {
      // The in-memory cart remains usable when session storage is unavailable.
    }
  }

  private restore(): BillingCartItem[] {
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(this.storageKey) ?? '[]');
      if (!Array.isArray(stored)) {
        return [];
      }
      return stored.filter((item): item is BillingCartItem =>
        Number.isInteger(item?.productId)
        && typeof item?.name === 'string'
        && Number.isFinite(item?.unitPrice)
        && Number.isInteger(item?.qty)
        && item.qty > 0
      );
    } catch {
      return [];
    }
  }
}
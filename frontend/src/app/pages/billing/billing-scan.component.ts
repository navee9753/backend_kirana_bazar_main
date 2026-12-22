import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, HostListener, OnDestroy, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';

import { BarcodeScannerComponent } from '../../shared/barcode-scanner/barcode-scanner.component';
import { HardwareBarcodeBuffer } from '../../shared/barcode-scanner/barcode-scanner.logic';
import { BillingCartItem, BillingCartService } from '../../services/billing-cart.service';
import { BarcodeProduct, InventoryService, Product } from '../../services/inventory.service';

type ScanToastAction = 'link' | 'add-anyway' | null;

@Component({
  selector: 'app-billing-scan-page',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, BarcodeScannerComponent],
  templateUrl: './billing-scan.component.html',
  styleUrls: ['./billing-scan.component.css']
})
export class BillingScanPageComponent implements OnDestroy {
  @ViewChild(BarcodeScannerComponent) private scanner?: BarcodeScannerComponent;
  products: Product[] = [];
  productSearch = '';
  productsLoading = false;
  pickerOpen = false;
  linkingBarcode = false;
  pendingBarcode: string | null = null;
  outOfStockProduct: BarcodeProduct | null = null;
  toastMessage = '';
  toastAction: ScanToastAction = null;
  toastTone: 'success' | 'warning' | 'error' = 'success';

  private readonly lookupInFlight = new Set<string>();
  private readonly subscriptions = new Subscription();
  private readonly hardwareBarcodeBuffer = new HardwareBarcodeBuffer();

  constructor(
    readonly cart: BillingCartService,
    private readonly inventoryService: InventoryService,
    private readonly router: Router
  ) {}

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeydown(event: KeyboardEvent): void {
    const target = event.target;
    const isTextField = target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable);
    const scannerManualInput = target instanceof HTMLInputElement && target.id === 'manual-scan-barcode';
    if (isTextField && !scannerManualInput) {
      this.hardwareBarcodeBuffer.reset();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.key === 'Enter') {
      const barcode = this.hardwareBarcodeBuffer.push('Enter', event.timeStamp);
      if (barcode) {
        event.preventDefault();
        this.scanner?.acceptExternalBarcode(barcode);
      }
      return;
    }
    if (event.key.length === 1) {
      this.hardwareBarcodeBuffer.push(event.key, event.timeStamp);
    }
  }

  onBarcodeScanned(barcode: string): void {
    const code = barcode.trim();
    if (!code || this.lookupInFlight.has(code)) {
      return;
    }
    this.lookupInFlight.add(code);
    this.subscriptions.add(this.inventoryService.getProductByBarcode(code).subscribe({
      next: (product) => {
        this.lookupInFlight.delete(code);
        this.pendingBarcode = null;
        this.outOfStockProduct = null;
        if (product.stock <= 0) {
          this.outOfStockProduct = product;
          this.showToast('Out of stock', 'warning', 'add-anyway');
          return;
        }
        this.addProduct(product);
      },
      error: (error: HttpErrorResponse) => {
        this.lookupInFlight.delete(code);
        if (error.status === 404) {
          this.pendingBarcode = code;
          this.outOfStockProduct = null;
          this.showToast('Barcode not found', 'warning', 'link');
          return;
        }
        this.showToast('Could not look up this barcode. Try scanning again.', 'error');
      }
    }));
  }

  get filteredProducts(): Product[] {
    const query = this.productSearch.trim().toLocaleLowerCase();
    return this.products.filter((product) =>
      !query
      || product.name.toLocaleLowerCase().includes(query)
      || (product.brand ?? '').toLocaleLowerCase().includes(query)
    );
  }

  openProductPicker(): void {
    this.pickerOpen = true;
    this.productSearch = '';
    if (this.products.length || this.productsLoading) {
      return;
    }
    this.productsLoading = true;
    this.subscriptions.add(this.inventoryService.getProducts().subscribe({
      next: (products) => {
        this.products = products ?? [];
        this.productsLoading = false;
      },
      error: () => {
        this.productsLoading = false;
        this.showToast('Products could not be loaded. Try again.', 'error');
      }
    }));
  }

  linkBarcodeToProduct(product: Product): void {
    if (this.pendingBarcode == null || product.id == null || this.linkingBarcode) {
      return;
    }
    this.linkingBarcode = true;
    this.subscriptions.add(this.inventoryService.assignProductBarcode(product.id, this.pendingBarcode).subscribe({
      next: (linkedProduct) => {
        this.linkingBarcode = false;
        this.pickerOpen = false;
        this.pendingBarcode = null;
        if (linkedProduct.stock <= 0) {
          this.outOfStockProduct = linkedProduct;
          this.showToast('Out of stock', 'warning', 'add-anyway');
          return;
        }
        this.addProduct(linkedProduct);
      },
      error: (error: HttpErrorResponse) => {
        this.linkingBarcode = false;
        const detail = this.serverMessage(error.error);
        this.showToast(detail || 'Could not link this barcode to the product.', 'error');
      }
    }));
  }

  addOutOfStockAnyway(): void {
    if (!this.outOfStockProduct) {
      return;
    }
    this.addProduct(this.outOfStockProduct);
  }

  clearToast(): void {
    this.toastMessage = '';
    this.toastAction = null;
    this.outOfStockProduct = null;
  }

  checkout(): void {
    void this.router.navigateByUrl('/billing');
  }

  currency(value: number): string {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(value);
  }

  private addProduct(product: BarcodeProduct): void {
    const item = this.cart.add({
      productId: product.id,
      name: product.name,
      unitPrice: Number(product.salePrice ?? 0)
    });
    this.showToast(`${product.name} added (x${item.qty})`, 'success');
  }

  private showToast(message: string, tone: 'success' | 'warning' | 'error', action: ScanToastAction = null): void {
    this.toastMessage = message;
    this.toastTone = tone;
    this.toastAction = action;
  }

  private serverMessage(body: unknown): string {
    if (typeof body === 'string') {
      return body;
    }
    if (body && typeof body === 'object') {
      const response = body as Record<string, unknown>;
      const detail = response['detail'] ?? response['message'];
      return typeof detail === 'string' ? detail : '';
    }
    return '';
  }
}
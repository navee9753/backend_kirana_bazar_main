import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BarcodeFormat } from '@zxing/library';
import { ZXingScannerModule } from '@zxing/ngx-scanner';
import { Subscription, of } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';

import { InventoryService, Product } from '../services/inventory.service';

interface QuickAddProduct {
  barcode: string;
  name: string;
  brand: string;
  category: string;
  currentStock: number | null;
  minStockAlert: number;
  purchasePrice: number | null;
  mrp: number | null;
  isLooseItem: boolean;
}

interface PublicBarcodeProduct {
  product_name?: string;
  quantity?: string;
  brands?: string;
  categories?: string;
}

interface PublicBarcodeResponse {
  status?: number;
  product?: PublicBarcodeProduct;
}

@Component({
  selector: 'app-scan-inspect',
  standalone: true,
  imports: [CommonModule, FormsModule, ZXingScannerModule],
  templateUrl: './scan-inspect.component.html',
  styleUrls: ['./scan-inspect.component.css']
})
export class ScanInspectComponent implements OnInit, OnDestroy {
  readonly canViewPurchasePrice = localStorage.getItem('kirana-user-role') === 'ADMIN';
  scannedBarcode = '';
  matchedProduct: Product | null = null;
  hasCameras = false;
  scannerEnabled = true;
  products: Product[] = [];
  manualBarcode = '';
  cameraPermissionDenied = false;
  productsLoading = true;
  productsError = '';
  isLookingUpBarcode = false;
  quickAddProduct: QuickAddProduct | null = null;
  barcodeDetailsFetched = false;
  quickAddError = '';
  quickAddSaving = false;
  savedToast = false;
  readonly allowedFormats = [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.QR_CODE
  ];
  readonly cameraConstraints: MediaTrackConstraints = {
    facingMode: { ideal: 'environment' }
  };
  readonly categories = [
    'Staples',
    'Snacks',
    'Dairy',
    'Beverages',
    'Household',
    'Personal Care',
    'Groceries'
  ];

  @ViewChild('productNameInput') private productNameInput?: ElementRef<HTMLInputElement>;
  @ViewChild('stockQtyInput') private stockQtyInput?: ElementRef<HTMLInputElement>;

  private barcodeLookupSubscription?: Subscription;
  private saveToastTimeout?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly inventoryService: InventoryService,
    private readonly http: HttpClient
  ) {}

  ngOnInit(): void {
    this.inventoryService.getProducts().subscribe({
      next: (products) => {
        this.products = products ?? [];
        this.productsLoading = false;
      },
      error: () => {
        this.productsLoading = false;
        this.productsError = 'Inventory could not be loaded. Please reload and try again.';
      }
    });
  }

  ngOnDestroy(): void {
    this.barcodeLookupSubscription?.unsubscribe();
    if (this.saveToastTimeout) {
      clearTimeout(this.saveToastTimeout);
    }
  }

  onScanSuccess(barcode: string): void {
    const value = barcode.trim();
    if (!value || value === this.scannedBarcode) {
      return;
    }

    this.playBeep();
    this.scannedBarcode = value;
    this.matchedProduct = this.products.find(product =>
      this.normalizeBarcode(product.barcode) === this.normalizeBarcode(value) ||
      this.normalizeBarcode(product.sku) === this.normalizeBarcode(value)
    ) ?? null;
    this.scannerEnabled = false;

    if (!this.matchedProduct) {
      this.quickAddProduct = {
        barcode: value,
        name: '',
        brand: '',
        category: 'Groceries',
        currentStock: null,
        minStockAlert: 5,
        purchasePrice: null,
        mrp: null,
        isLooseItem: false
      };
      this.barcodeDetailsFetched = false;
      this.quickAddError = '';
      this.lookupPublicBarcode(value);
    }
  }

  onCamerasFound(cameras: MediaDeviceInfo[]): void {
    this.hasCameras = cameras.length > 0;
  }

  onPermissionResponse(granted: boolean): void {
    this.cameraPermissionDenied = !granted;
  }

  scanManualBarcode(): void {
    if (!this.manualBarcode.trim()) {
      return;
    }
    this.onScanSuccess(this.manualBarcode);
    this.manualBarcode = '';
  }

  resumeScanning(): void {
    this.barcodeLookupSubscription?.unsubscribe();
    this.barcodeLookupSubscription = undefined;
    this.scannedBarcode = '';
    this.matchedProduct = null;
    this.quickAddProduct = null;
    this.barcodeDetailsFetched = false;
    this.quickAddError = '';
    this.isLookingUpBarcode = false;
    this.scannerEnabled = true;
  }

  saveAndScanNext(): void {
    const draft = this.quickAddProduct;
    if (!draft || this.quickAddSaving) {
      return;
    }

    if (
      !draft.name.trim() ||
      draft.currentStock == null ||
      draft.purchasePrice == null ||
      draft.mrp == null ||
      ![draft.currentStock, draft.purchasePrice, draft.mrp].every(
        (value) => Number.isFinite(value) && value >= 0
      )
    ) {
      this.quickAddError = 'Enter a product name, stock quantity, buy price, and MRP to save.';
      return;
    }

    const product: Product = {
      barcode: draft.barcode,
      name: draft.name.trim(),
      brand: draft.brand.trim(),
      category: draft.category,
      currentStock: draft.currentStock,
      minStockAlert: draft.minStockAlert,
      purchasePrice: draft.purchasePrice,
      mrp: draft.mrp,
      salePrice: draft.mrp,
      isLooseItem: draft.isLooseItem
    };

    this.quickAddSaving = true;
    this.quickAddError = '';
    this.inventoryService.addProduct(product).subscribe({
      next: (savedProduct) => {
        const localProduct = {
          ...product,
          ...savedProduct,
          barcode: savedProduct.barcode ?? product.barcode
        };
        this.products = [
          ...this.products.filter(
            (item) => this.normalizeBarcode(item.barcode) !== this.normalizeBarcode(product.barcode)
          ),
          localProduct
        ];
        this.quickAddSaving = false;
        this.scannedBarcode = '';
        this.matchedProduct = null;
        this.quickAddProduct = null;
        this.barcodeDetailsFetched = false;
        this.isLookingUpBarcode = false;
        this.scannerEnabled = true;
        this.showSavedToast();
      },
      error: () => {
        this.quickAddSaving = false;
        this.quickAddError = 'Could not save this product. Please check your connection and try again.';
      }
    });
  }

  get isLowStock(): boolean {
    return !!this.matchedProduct &&
      Number(this.matchedProduct.currentStock) <= Number(this.matchedProduct.minStockAlert);
  }

  get shelfValue(): number {
    if (!this.matchedProduct) {
      return 0;
    }
    return Number(this.matchedProduct.currentStock ?? 0) * Number(this.matchedProduct.purchasePrice ?? 0);
  }

  private normalizeBarcode(value: string | undefined): string {
    return (value ?? '').trim().toLowerCase();
  }

  private lookupPublicBarcode(barcode: string): void {
    this.isLookingUpBarcode = true;
    this.barcodeLookupSubscription = this.http
      .get<PublicBarcodeResponse>(`https://world.openfoodfacts.org/api/v0/product/${encodeURIComponent(barcode)}.json`)
      .pipe(
        catchError(() => of(null)),
        switchMap((response) => {
          if (response?.status === 1) {
            return of(response);
          }
          return this.http
            .get<PublicBarcodeResponse>(`https://world.openbeautyfacts.org/api/v0/product/${encodeURIComponent(barcode)}.json`)
            .pipe(catchError(() => of(null)));
        })
      )
      .subscribe((response) => {
        this.isLookingUpBarcode = false;
        if (this.scannedBarcode !== barcode || !this.quickAddProduct) {
          return;
        }

        const publicProduct = response?.status === 1 ? response.product : undefined;
        if (publicProduct) {
          const name = publicProduct.product_name?.trim() ?? '';
          const quantity = publicProduct.quantity?.trim();
          this.quickAddProduct = {
            ...this.quickAddProduct,
            name: name && quantity ? `${name} ${quantity}` : name,
            brand: publicProduct.brands?.trim() ?? '',
            category: this.mapCategory(publicProduct.categories)
          };
          this.barcodeDetailsFetched = true;
          setTimeout(() => {
            if (this.quickAddProduct?.name) {
              this.stockQtyInput?.nativeElement.focus();
            } else {
              this.productNameInput?.nativeElement.focus();
            }
          });
          return;
        }

        setTimeout(() => this.productNameInput?.nativeElement.focus());
      });
  }

  private mapCategory(categories: string | undefined): string {
    const value = (categories ?? '').toLocaleLowerCase();
    if (/personal care|cosmetic|hygiene|toiletr|soap|shampoo|skin care|beauty/.test(value)) {
      return 'Personal Care';
    }
    if (/household|cleaning|detergent|laundry|home care/.test(value)) {
      return 'Household';
    }
    if (/dairy|milk|cheese|yogurt|yoghurt|cream|butter/.test(value)) {
      return 'Dairy';
    }
    if (/beverage|drink|juice|tea|coffee|water/.test(value)) {
      return 'Beverages';
    }
    if (/snack|chocolate|biscuit|cookie|chips|confectionery|candy/.test(value)) {
      return 'Snacks';
    }
    if (/staple|rice|grain|cereal|pulse|lentil|flour|pasta|oil/.test(value)) {
      return 'Staples';
    }
    return 'Groceries';
  }

  private showSavedToast(): void {
    this.savedToast = true;
    if (this.saveToastTimeout) {
      clearTimeout(this.saveToastTimeout);
    }
    this.saveToastTimeout = setTimeout(() => {
      this.savedToast = false;
    }, 1800);
  }

  private playBeep(): void {
    if (typeof window === 'undefined') {
      return;
    }

    const AudioContextConstructor = window.AudioContext;
    if (!AudioContextConstructor) {
      return;
    }

    try {
      const context = new AudioContextConstructor();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.13);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.14);
      oscillator.addEventListener('ended', () => void context.close(), { once: true });
    } catch {
      // Camera scanning remains usable if the browser blocks audio playback.
    }
  }
}

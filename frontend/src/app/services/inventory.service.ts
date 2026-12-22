import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Observable, from, of, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import { environment } from '../../environments/environment';
import { OfflineDbService } from './offline-db.service';
import { OfflineSyncService } from './offline-sync.service';

export interface Product {
  id?: number;
  name: string;
  brand: string;
  category: string;
  currentStock: number;
  minStockAlert: number;
  isLooseItem?: boolean;
  purchasePrice: number;
  mrp: number;
  salePrice?: number;
  unit?: string;
  barcode?: string;
  sku?: string;
  hsn?: string;
}

export interface BarcodeProduct {
  id: number;
  name: string;
  salePrice: number;
  stock: number;
  unit: string;
  barcode: string;
}

export interface Khata {
  id?: number;
  customerName: string;
  phoneNumber: string | null;
  outstandingBalance: number;
  lastUpdated?: string;
}

export interface DashboardSummary {
  totalProducts: number;
  lowStockCount: number;
  inventoryValue: number;
  totalKhataOutstanding: number;
  totalKhataEntries: number;
}

export interface LoginRequest {
  phoneNumber: string;
  password: string;
}

export interface LoginResponse {
  userId?: string;
  phoneNumber: string;
  role: 'ADMIN' | 'WORKER' | 'ROLE_ADMIN' | 'ROLE_WORKER';
  token?: string;
}

export interface FestivalConfig {
  id?: number;
  festivalName: string;
  daysBeforeAlert: number;
  recommendedCategories: string;
}

export interface Supplier {
  id?: number;
  name: string;
  contactPerson?: string;
  phoneNumber: string;
  email?: string;
  companyBrand?: string;
  pendingPayable: number;
  lastDeliveryDate?: string | null;
}

export interface SupplierPurchase {
  id: number;
  supplierId: number;
  productId: number;
  quantityPurchased: number;
  purchaseRate: number;
  totalAmount: number;
  purchaseDate: string;
}

export interface BulkImportResponse {
  importedCount: number;
}

@Injectable({
  providedIn: 'root'
})
export class InventoryService {
  private readonly apiBaseUrl = environment.apiBaseUrl;
  private readonly productUrl = `${this.apiBaseUrl}/api/products`;
  private readonly khataUrl = `${this.apiBaseUrl}/api/khata`;
  private readonly userUrl = `${this.apiBaseUrl}/api/users`;
  private readonly supplierStorageKey = 'kirana-suppliers';

  constructor(
    private http: HttpClient,
    private readonly offlineDb: OfflineDbService,
    private readonly offlineSync: OfflineSyncService
  ) {}

  private authHeaders(): HttpHeaders {
    const token = localStorage.getItem('kirana-auth-token');
    if (!token || token === 'demo-token' || token.trim().length === 0) {
      localStorage.removeItem('kirana-auth-token');
      return new HttpHeaders();
    }

    return new HttpHeaders({
      Authorization: `Bearer ${token}`
    });
  }

  private readLocalSuppliers(): Supplier[] {
    const raw = localStorage.getItem(this.supplierStorageKey);
    if (!raw) {
      return this.defaultSuppliers();
    }

    try {
      const parsed = JSON.parse(raw) as Array<Partial<Supplier> & {
        supplierName?: string;
        firmName?: string;
        details?: string;
      }>;
      return Array.isArray(parsed) && parsed.length > 0
        ? parsed.map((supplier) => ({
          id: supplier.id,
          name: supplier.name || supplier.firmName || supplier.supplierName || 'Supplier',
          contactPerson: supplier.contactPerson || supplier.supplierName,
          phoneNumber: supplier.phoneNumber || '',
          email: supplier.email,
          companyBrand: supplier.companyBrand || supplier.details,
          pendingPayable: Number(supplier.pendingPayable ?? 0),
          lastDeliveryDate: supplier.lastDeliveryDate ?? null
        }))
        : this.defaultSuppliers();
    } catch {
      return this.defaultSuppliers();
    }
  }

  private defaultSuppliers(): Supplier[] {
    return [{
      id: 1,
      name: 'Kamal Traders',
      contactPerson: 'Rajesh Kumar',
      phoneNumber: '9876543210',
      email: 'kamaltraders@gmail.com',
      companyBrand: 'Rice and pulses',
      pendingPayable: 0,
      lastDeliveryDate: null
    }];
  }

  private persistLocalSuppliers(suppliers: Supplier[]): void {
    localStorage.setItem(this.supplierStorageKey, JSON.stringify(suppliers));
  }

  getProducts(): Observable<Product[]> {
    return this.http.get<Product[]>(this.productUrl, { headers: this.authHeaders() }).pipe(
      switchMap((products) => from(this.offlineSync.cacheProductsSnapshot(products)).pipe(
        switchMap(() => from(this.offlineSync.getCachedProducts()))
      )),
      catchError((error: unknown) => {
        if (!(error instanceof HttpErrorResponse) || error.status !== 0) {
          return throwError(() => error);
        }
        return from(this.offlineSync.getCachedProducts());
      })
    );
  }

  importProducts(file: File): Observable<BulkImportResponse> {
    const formData = new FormData();
    formData.append('file', file);
    return this.http.post<BulkImportResponse>(`${this.productUrl}/import`, formData, {
      headers: this.authHeaders()
    });
  }

  exportProducts(): Observable<Blob> {
    return this.http.get(`${this.productUrl}/export`, {
      headers: this.authHeaders(),
      responseType: 'blob'
    });
  }

  getDashboardSummary(): Observable<DashboardSummary> {
    return this.http.get<DashboardSummary>(`${this.apiBaseUrl}/api/dashboard/summary`, { headers: this.authHeaders() });
  }

  addProduct(product: Product): Observable<Product> {
    return this.offlineSync.executeOrQueue<Product>(
      this.productUrl,
      'POST',
      product,
      `Create product: ${product.name}`
    );
  }

  updateProduct(id: number, product: Product): Observable<Product> {
    return this.offlineSync.executeOrQueue<Product>(
      `${this.productUrl}/${id}`,
      'PUT',
      product,
      `Update product: ${product.name}`
    );
  }

  getProductByBarcode(barcode: string): Observable<BarcodeProduct> {
    return this.http.get<BarcodeProduct>(
      `${this.productUrl}/barcode/${encodeURIComponent(barcode)}`,
      { headers: this.authHeaders() }
    );
  }

  assignProductBarcode(id: number, barcode: string): Observable<BarcodeProduct> {
    return this.http.put<BarcodeProduct>(
      `${this.productUrl}/${id}/barcode`,
      { barcode },
      { headers: this.authHeaders() }
    );
  }

  clearProductBarcode(id: number): Observable<void> {
    return this.http.delete<void>(`${this.productUrl}/${id}/barcode`, { headers: this.authHeaders() });
  }

  deductStockBatch(items: Array<{ productId: number; quantity: number }>): Observable<void> {
    return this.offlineSync.executeOrQueue<void>(
      `${this.apiBaseUrl}/api/checkout/stock-deductions`,
      'POST',
      { items },
      'POS bill stock deduction'
    );
  }

  deleteProduct(id: number): Observable<void> {
    return this.http.delete<void>(`${this.productUrl}/${id}`, { headers: this.authHeaders() }).pipe(
      switchMap(() => from(this.offlineDb.db.products.delete(id))),
      map(() => undefined)
    );
  }

  getKhata(): Observable<Khata[]> {
    return this.http.get<Khata[]>(`${this.khataUrl}/customers`, { headers: this.authHeaders() });
  }

  getSuppliers(): Observable<Supplier[]> {
    return this.http.get<Supplier[]>(`${this.apiBaseUrl}/api/suppliers`, { headers: this.authHeaders() }).pipe(
      catchError(() => of(this.readLocalSuppliers()))
    );
  }

  importSuppliers(file: File): Observable<BulkImportResponse> {
    const formData = new FormData();
    formData.append('file', file);
    return this.http.post<BulkImportResponse>(`${this.apiBaseUrl}/api/suppliers/import`, formData, {
      headers: this.authHeaders()
    });
  }

  addSupplier(supplier: Supplier): Observable<Supplier> {
    return this.http.post<Supplier>(`${this.apiBaseUrl}/api/suppliers`, supplier, { headers: this.authHeaders() });
  }

  recordSupplierPurchase(supplierId: number, purchase: Omit<SupplierPurchase, 'id' | 'supplierId' | 'totalAmount' | 'purchaseDate'>): Observable<SupplierPurchase> {
    return this.http.post<SupplierPurchase>(
      `${this.apiBaseUrl}/api/suppliers/${supplierId}/purchases`,
      purchase,
      { headers: this.authHeaders() }
    );
  }

  getSupplierPurchases(supplierId: number): Observable<SupplierPurchase[]> {
    return this.http.get<SupplierPurchase[]>(
      `${this.apiBaseUrl}/api/suppliers/${supplierId}/purchases`,
      { headers: this.authHeaders() }
    );
  }

  addKhata(entry: Khata): Observable<Khata> {
    return this.http.post<Khata>(this.khataUrl, entry, { headers: this.authHeaders() });
  }

  updateKhata(id: number, entry: Khata): Observable<Khata> {
    return this.http.put<Khata>(`${this.khataUrl}/${id}`, entry, { headers: this.authHeaders() });
  }

  deleteKhata(id: number): Observable<void> {
    return this.http.delete<void>(`${this.khataUrl}/${id}`, { headers: this.authHeaders() });
  }

  getFestivalConfigs(): Observable<FestivalConfig[]> {
    return this.http.get<FestivalConfig[]>(`${this.apiBaseUrl}/api/festivals`, { headers: this.authHeaders() });
  }

  loginUser(payload: LoginRequest): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.userUrl}/login`, payload);
  }
}

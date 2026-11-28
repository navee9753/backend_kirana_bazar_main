import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { liveQuery } from 'dexie';
import { BehaviorSubject, Observable, Subject, firstValueFrom, from, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

import type { Product } from './inventory.service';
import { OfflineDbService } from './offline-db.service';
import type { SyncQueueRecord } from './offline-db.service';
import type { KhataCustomer, KhataTransaction } from './khata.service';

type RequestMethod = 'POST' | 'PUT';
type QueuedPayload = Record<string, unknown>;

export interface TemporaryEntityMapping {
  entity: 'product' | 'customer';
  localId: number;
  serverId: number;
}

@Injectable({ providedIn: 'root' })
export class OfflineSyncService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly onlineSubject = new BehaviorSubject<boolean>(
    typeof navigator === 'undefined' || navigator.onLine
  );
  private readonly entityMappingSubject = new Subject<TemporaryEntityMapping>();
  private readonly syncErrorSubject = new BehaviorSubject<string | null>(null);
  private readonly syncMessageSubject = new BehaviorSubject<string | null>(null);
  private readonly productPath = '/api/products';
  private readonly khataCustomersPath = '/api/khata/customers';
  private processPromise: Promise<void> | null = null;
  private syncMessageTimeout: ReturnType<typeof setTimeout> | null = null;

  readonly isOnline$ = this.onlineSubject.asObservable();
  readonly entityMappings$ = this.entityMappingSubject.asObservable();
  readonly syncError$ = this.syncErrorSubject.asObservable();
  readonly syncMessage$ = this.syncMessageSubject.asObservable();
  readonly pendingSyncCount$: Observable<number> = from(
    liveQuery(() => this.offlineDb.db.syncQueue.count())
  );

  constructor(
    private readonly http: HttpClient,
    private readonly offlineDb: OfflineDbService
  ) {
    const handleOnline = () => {
      this.onlineSubject.next(true);
      this.syncErrorSubject.next(null);
      void this.processSyncQueue().catch((error: unknown) => this.reportSyncError(error));
    };
    const handleOffline = () => this.onlineSubject.next(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (this.syncMessageTimeout) {
        clearTimeout(this.syncMessageTimeout);
      }
    });

    if (this.onlineSubject.value) {
      void this.processSyncQueue().catch((error: unknown) => this.reportSyncError(error));
    }
  }

  executeOrQueue<T>(
    endpoint: string,
    method: RequestMethod,
    payload: unknown,
    description: string
  ): Observable<T> {
    if (!navigator.onLine) {
      return from(this.queueRequest(endpoint, method, payload, description)).pipe(
        map((result) => result as T)
      );
    }

    return this.http.request<T>(method, endpoint, {
      body: payload,
      headers: this.authHeaders()
    }).pipe(
      switchMap((response) => from(this.applySuccessfulChange(endpoint, method, payload, response))
        .pipe(map(() => response))),
      catchError((error: unknown) => {
        if (error instanceof HttpErrorResponse && error.status === 0) {
          return from(this.queueRequest(endpoint, method, payload, description))
            .pipe(map((result) => result as T));
        }
        return throwError(() => error);
      })
    );
  }

  async cacheProductsSnapshot(products: Product[]): Promise<void> {
    if (this.processPromise) {
      await this.processPromise;
    }
    const db = this.offlineDb.db;
    await db.transaction('rw', db.products, db.syncQueue, async () => {
      const localProducts = await db.products.filter((product) => product.id < 0).toArray();
      await db.products.clear();
      await db.products.bulkPut([
        ...products.filter((product): product is Product & { id: number } => product.id != null),
        ...localProducts
      ]);
      await this.replayQueuedProductChanges();
    });
  }

  async cacheCustomersSnapshot(customers: KhataCustomer[]): Promise<void> {
    if (this.processPromise) {
      await this.processPromise;
    }
    const db = this.offlineDb.db;
    await db.transaction('rw', db.khataCustomers, db.products, db.syncQueue, async () => {
      const localCustomers = await db.khataCustomers.filter((customer) => customer.id < 0).toArray();
      await db.khataCustomers.clear();
      await db.khataCustomers.bulkPut([
        ...customers,
        ...localCustomers
      ]);
      await this.replayQueuedKhataChanges();
    });
  }

  async getCachedProducts(): Promise<Product[]> {
    return this.offlineDb.db.products.toArray();
  }

  async getCachedCustomers(): Promise<KhataCustomer[]> {
    return this.offlineDb.db.khataCustomers.toArray();
  }

  async getCachedTransactions(customerId: number): Promise<KhataTransaction[]> {
    const records = await this.offlineDb.db.syncQueue.orderBy('timestamp').toArray();
    return records.flatMap((record) => {
      const payload = this.asPayload(record.payload);
      const endpoint = this.apiPath(record.endpoint);
      let transaction: KhataTransaction | null = null;

      const customerTransaction = endpoint.match(/^\/api\/khata\/customers\/(-?\d+)\/transactions$/);
      if (record.method === 'POST' && customerTransaction
        && Number(customerTransaction[1]) === customerId) {
        transaction = {
          id: -(record.id ?? record.timestamp),
          customerId,
          transactionType: payload['transactionType'] === 'PAYMENT_RECEIVED'
            ? 'PAYMENT_RECEIVED'
            : 'UDHAR_GIVEN',
          amount: Number(payload['amount'] ?? 0),
          notes: typeof payload['notes'] === 'string' ? payload['notes'] : null,
          transactionDate: new Date(record.timestamp).toISOString()
        };
      } else if (record.method === 'POST' && endpoint === '/api/khata/checkout-credit'
        && Number(payload['customerId']) === customerId) {
        transaction = {
          id: -(record.id ?? record.timestamp),
          customerId,
          transactionType: 'UDHAR_GIVEN',
          amount: Number(payload['totalAmount'] ?? 0),
          notes: typeof payload['itemsSummary'] === 'string'
            ? `POS Bill: ${payload['itemsSummary']}`
            : 'POS Bill',
          transactionDate: new Date(record.timestamp).toISOString()
        };
      }
      return transaction ? [transaction] : [];
    }).reverse();
  }

  async processSyncQueue(): Promise<void> {
    if (this.processPromise) {
      return this.processPromise;
    }
    this.processPromise = this.syncQueuedRequests().finally(() => {
      this.processPromise = null;
    });
    return this.processPromise;
  }

  private async queueRequest(
    endpoint: string,
    method: RequestMethod,
    payload: unknown,
    description: string
  ): Promise<unknown> {
    const db = this.offlineDb.db;
    return db.transaction('rw', db.products, db.khataCustomers, db.syncQueue, async () => {
      const timestamp = Date.now();
      const queueId = await db.syncQueue.add({ endpoint, method, payload, timestamp, description });
      return this.applyOptimisticChange(endpoint, method, payload, -queueId);
    });
  }

  private async syncQueuedRequests(): Promise<void> {
    if (!navigator.onLine) {
      return;
    }
    const initialQueueCount = await this.offlineDb.db.syncQueue.count();
    if (initialQueueCount === 0) {
      return;
    }

    while (navigator.onLine) {
      const record = await this.offlineDb.db.syncQueue.orderBy('timestamp').first();
      if (!record) {
        break;
      }
      if (!navigator.onLine) {
        this.onlineSubject.next(false);
        return;
      }
      if (record.id == null) {
        throw new Error('A queued offline request is missing its local ID.');
      }

      try {
        const response = await firstValueFrom(this.http.request<unknown>(
          record.method,
          record.endpoint,
          { body: record.payload, headers: this.authHeaders() }
        ));
        await this.remapTemporaryEntity(record, response);
        await this.offlineDb.db.syncQueue.delete(record.id);
        this.syncErrorSubject.next(null);
      } catch (error: unknown) {
        this.reportSyncError(error);
        return;
      }
    }

    if (navigator.onLine && await this.offlineDb.db.syncQueue.count() === 0) {
      this.showSyncMessage('All offline bills synced to cloud!');
    }
  }

  private async applyOptimisticChange(
    endpoint: string,
    method: RequestMethod,
    rawPayload: unknown,
    temporaryId: number
  ): Promise<unknown> {
    const payload = this.asPayload(rawPayload);
    const path = this.apiPath(endpoint);

    if (path === this.productPath && method === 'POST') {
      const product = this.productFromPayload(payload, temporaryId);
      await this.offlineDb.db.products.put(product);
      return product;
    }
    const productId = this.pathId(path, this.productPath);
    if (productId != null && method === 'PUT') {
      const product = this.productFromPayload({
        ...(await this.offlineDb.db.products.get(productId)),
        ...payload
      }, productId);
      await this.offlineDb.db.products.put(product);
      return product;
    }

    if (path === this.khataCustomersPath && method === 'POST') {
      const customer = this.customerFromPayload(payload, temporaryId);
      await this.offlineDb.db.khataCustomers.put(customer);
      return customer;
    }
    const customerId = this.pathId(path, this.khataCustomersPath);
    if (customerId != null && method === 'PUT') {
      const existing = await this.offlineDb.db.khataCustomers.get(customerId);
      const customer = this.customerFromPayload(payload, customerId, existing);
      await this.offlineDb.db.khataCustomers.put(customer);
      return customer;
    }

    if (path === '/api/checkout/stock-deductions') {
      await this.applyStockDeductions(this.stockItems(payload['items']));
      return undefined;
    }
    if (path === '/api/khata/checkout-credit') {
      const items = this.stockItems(payload['cartItems']);
      await this.applyStockDeductions(items);
      const id = Number(payload['customerId']);
      const customer = await this.applyCustomerBalanceChange(id, Number(payload['totalAmount']), 'UDHAR_GIVEN');
      return customer;
    }
    const transactionCustomer = path.match(/^\/api\/khata\/customers\/(-?\d+)\/transactions$/);
    if (transactionCustomer) {
      const id = Number(transactionCustomer[1]);
      return this.applyCustomerBalanceChange(
        id,
        Number(payload['amount']),
        payload['transactionType'] === 'PAYMENT_RECEIVED' ? 'PAYMENT_RECEIVED' : 'UDHAR_GIVEN'
      );
    }
    return payload;
  }

  private async applySuccessfulChange(
    endpoint: string,
    method: RequestMethod,
    rawPayload: unknown,
    response: unknown
  ): Promise<void> {
    const path = this.apiPath(endpoint);
    const payload = this.asPayload(rawPayload);
    if ((path === this.productPath && method === 'POST')
      || (this.pathId(path, this.productPath) != null && method === 'PUT')) {
      if (this.isProduct(response)) {
        await this.offlineDb.db.products.put(response);
      }
      return;
    }
    if ((path === this.khataCustomersPath && method === 'POST')
      || (this.pathId(path, this.khataCustomersPath) != null && method === 'PUT')) {
      if (this.isKhataCustomer(response)) {
        await this.offlineDb.db.khataCustomers.put(response);
      }
      return;
    }
    if (path === '/api/checkout/stock-deductions') {
      await this.applyStockDeductions(this.stockItems(payload['items']));
      return;
    }
    if (path === '/api/khata/checkout-credit') {
      await this.applyStockDeductions(this.stockItems(payload['cartItems']));
      if (this.isKhataCustomer(response)) {
        await this.offlineDb.db.khataCustomers.put(response);
      } else {
        await this.applyCustomerBalanceChange(
          Number(payload['customerId']),
          Number(payload['totalAmount']),
          'UDHAR_GIVEN'
        );
      }
      return;
    }
    const transactionCustomer = path.match(/^\/api\/khata\/customers\/(-?\d+)\/transactions$/);
    if (transactionCustomer && this.isKhataCustomer(response)) {
      await this.offlineDb.db.khataCustomers.put(response);
    }
  }

  private async replayQueuedProductChanges(): Promise<void> {
    const records = await this.offlineDb.db.syncQueue.orderBy('timestamp').toArray();
    for (const record of records) {
      const path = this.apiPath(record.endpoint);
      const payload = this.asPayload(record.payload);
      if (path === '/api/checkout/stock-deductions' && record.method === 'POST') {
        await this.applyStockDeductions(this.stockItems(payload['items']));
      } else if (path === '/api/khata/checkout-credit' && record.method === 'POST') {
        await this.applyStockDeductions(this.stockItems(payload['cartItems']));
      } else {
        const productId = this.pathId(path, this.productPath);
        if (productId != null && record.method === 'PUT') {
          await this.offlineDb.db.products.put(this.productFromPayload({
            ...(await this.offlineDb.db.products.get(productId)),
            ...payload
          }, productId));
        }
      }
    }
  }

  private async replayQueuedKhataChanges(): Promise<void> {
    const records = await this.offlineDb.db.syncQueue.orderBy('timestamp').toArray();
    for (const record of records) {
      const path = this.apiPath(record.endpoint);
      const payload = this.asPayload(record.payload);
      if (path === this.khataCustomersPath && record.method === 'POST') {
        continue;
      }
      const customerId = this.pathId(path, this.khataCustomersPath);
      if (customerId != null && record.method === 'PUT') {
        const existing = await this.offlineDb.db.khataCustomers.get(customerId);
        await this.offlineDb.db.khataCustomers.put(
          this.customerFromPayload(payload, customerId, existing)
        );
      } else if (path === '/api/khata/checkout-credit' && record.method === 'POST') {
        await this.applyCustomerBalanceChange(
          Number(payload['customerId']),
          Number(payload['totalAmount']),
          'UDHAR_GIVEN'
        );
      } else {
        const transactionCustomer = path.match(/^\/api\/khata\/customers\/(-?\d+)\/transactions$/);
        if (transactionCustomer && record.method === 'POST') {
          await this.applyCustomerBalanceChange(
            Number(transactionCustomer[1]),
            Number(payload['amount']),
            payload['transactionType'] === 'PAYMENT_RECEIVED' ? 'PAYMENT_RECEIVED' : 'UDHAR_GIVEN'
          );
        }
      }
    }
  }

  private async applyStockDeductions(items: Array<{ productId: number; quantity: number }>): Promise<void> {
    for (const item of items) {
      const product = await this.offlineDb.db.products.get(item.productId);
      if (!product) {
        continue;
      }
      await this.offlineDb.db.products.put({
        ...product,
        currentStock: Math.round(
          (Number(product.currentStock ?? 0) - item.quantity + Number.EPSILON) * 1000
        ) / 1000
      });
    }
  }

  private async applyCustomerBalanceChange(
    customerId: number,
    amount: number,
    type: 'UDHAR_GIVEN' | 'PAYMENT_RECEIVED'
  ): Promise<KhataCustomer | undefined> {
    const customer = await this.offlineDb.db.khataCustomers.get(customerId);
    if (!customer) {
      return undefined;
    }
    const balance = Number(customer.outstandingBalance ?? 0)
      + (type === 'UDHAR_GIVEN' ? amount : -amount);
    const updated = {
      ...customer,
      outstandingBalance: balance,
      lastUpdated: new Date().toISOString()
    };
    await this.offlineDb.db.khataCustomers.put(updated);
    return updated;
  }

  private productFromPayload(payload: QueuedPayload, id: number): Product & { id: number } {
    return {
      id,
      name: String(payload['name'] ?? ''),
      brand: String(payload['brand'] ?? ''),
      category: String(payload['category'] ?? ''),
      currentStock: Number(payload['currentStock'] ?? 0),
      minStockAlert: Number(payload['minStockAlert'] ?? 0),
      purchasePrice: Number(payload['purchasePrice'] ?? 0),
      mrp: Number(payload['mrp'] ?? 0),
      salePrice: payload['salePrice'] == null ? undefined : Number(payload['salePrice']),
      isLooseItem: typeof payload['isLooseItem'] === 'boolean' ? payload['isLooseItem'] : undefined,
      unit: typeof payload['unit'] === 'string' ? payload['unit'] : undefined,
      barcode: typeof payload['barcode'] === 'string' ? payload['barcode'] : undefined,
      sku: typeof payload['sku'] === 'string' ? payload['sku'] : undefined,
      hsn: typeof payload['hsn'] === 'string' ? payload['hsn'] : undefined
    };
  }

  private customerFromPayload(
    payload: QueuedPayload,
    id: number,
    existing?: KhataCustomer
  ): KhataCustomer {
    return {
      id,
      customerName: String(payload['customerName'] ?? existing?.customerName ?? ''),
      phoneNumber: typeof payload['phoneNumber'] === 'string'
        ? payload['phoneNumber']
        : existing?.phoneNumber ?? null,
      address: typeof payload['address'] === 'string'
        ? payload['address']
        : existing?.address ?? null,
      creditLimit: Number(payload['creditLimit'] ?? existing?.creditLimit ?? 5000),
      outstandingBalance: existing?.outstandingBalance ?? 0,
      lastUpdated: new Date().toISOString()
    };
  }

  private isProduct(value: unknown): value is Product & { id: number } {
    if (!value || typeof value !== 'object') {
      return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record['id'] === 'number'
      && typeof record['name'] === 'string'
      && typeof record['brand'] === 'string'
      && typeof record['category'] === 'string'
      && typeof record['currentStock'] === 'number'
      && typeof record['minStockAlert'] === 'number'
      && typeof record['purchasePrice'] === 'number'
      && typeof record['mrp'] === 'number';
  }

  private isKhataCustomer(value: unknown): value is KhataCustomer {
    if (!value || typeof value !== 'object') {
      return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record['id'] === 'number'
      && typeof record['customerName'] === 'string'
      && (typeof record['phoneNumber'] === 'string' || record['phoneNumber'] === null)
      && (typeof record['address'] === 'string' || record['address'] === null)
      && typeof record['creditLimit'] === 'number'
      && typeof record['outstandingBalance'] === 'number'
      && typeof record['lastUpdated'] === 'string';
  }

  private stockItems(value: unknown): Array<{ productId: number; quantity: number }> {
    if (!Array.isArray(value)) {
      return [];
    }
    return value.flatMap((item: unknown) => {
      if (!item || typeof item !== 'object') {
        return [];
      }
      const record = item as Record<string, unknown>;
      const productId = Number(record['productId']);
      const quantity = Number(record['quantity']);
      return Number.isFinite(productId) && Number.isFinite(quantity) && quantity > 0
        ? [{ productId, quantity }]
        : [];
    });
  }

  private pathId(path: string, collectionPath: string): number | null {
    const prefix = `${collectionPath}/`;
    if (!path.startsWith(prefix)) {
      return null;
    }
    const suffix = path.slice(prefix.length);
    return /^-?\d+$/.test(suffix) ? Number(suffix) : null;
  }

  private apiPath(endpoint: string): string {
    try {
      return new URL(endpoint, window.location.origin).pathname;
    } catch (error: unknown) {
      throw new Error(`Invalid queued API endpoint: ${endpoint}`, { cause: error });
    }
  }

  private asPayload(value: unknown): QueuedPayload {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as QueuedPayload
      : {};
  }

  private authHeaders(): HttpHeaders {
    const token = localStorage.getItem('kirana-auth-token');
    return token && token !== 'demo-token' && token.trim()
      ? new HttpHeaders({ Authorization: `Bearer ${token}` })
      : new HttpHeaders();
  }

  private async remapTemporaryEntity(record: SyncQueueRecord, response: unknown): Promise<void> {
    const path = this.apiPath(record.endpoint);
    const productCreate = path === this.productPath && record.method === 'POST';
    const customerCreate = path === this.khataCustomersPath && record.method === 'POST';
    if (!productCreate && !customerCreate) {
      return;
    }

    if (productCreate) {
      if (!this.isProduct(response)) {
        return;
      }
      const serverId = response.id;
      const localId = record.id == null ? null : -record.id;
      const local = localId == null ? undefined : await this.offlineDb.db.products.get(localId);
      if (local) {
        await this.offlineDb.db.products.delete(local.id);
        await this.offlineDb.db.products.put({ ...local, id: serverId });
        await this.remapQueuedReferences(local.id, serverId, 'product');
        this.entityMappingSubject.next({ entity: 'product', localId: local.id, serverId });
      }
    } else {
      if (!this.isKhataCustomer(response)) {
        return;
      }
      const serverId = response.id;
      const localId = record.id == null ? null : -record.id;
      const local = localId == null ? undefined : await this.offlineDb.db.khataCustomers.get(localId);
      if (local) {
        await this.offlineDb.db.khataCustomers.delete(local.id);
        await this.offlineDb.db.khataCustomers.put({ ...local, id: serverId });
        await this.remapQueuedReferences(local.id, serverId, 'customer');
        this.entityMappingSubject.next({ entity: 'customer', localId: local.id, serverId });
      }
    }
  }

  private async remapQueuedReferences(
    temporaryId: number,
    serverId: number,
    entity: 'product' | 'customer'
  ): Promise<void> {
    const records = await this.offlineDb.db.syncQueue.toArray();
    for (const record of records) {
      if (record.id == null) {
        continue;
      }
      const payload = this.asPayload(record.payload);
      let changed = false;
      if (entity === 'customer' && Number(payload['customerId']) === temporaryId) {
        payload['customerId'] = serverId;
        changed = true;
      }
      for (const key of entity === 'product' ? ['items', 'cartItems'] : []) {
        const items = payload[key];
        if (Array.isArray(items)) {
          payload[key] = items.map((item: unknown) => {
            if (!item || typeof item !== 'object') {
              return item;
            }
            const value = item as Record<string, unknown>;
            if (Number(value['productId']) === temporaryId) {
              changed = true;
              return { ...value, productId: serverId };
            }
            return value;
          });
        }
      }
      let endpoint = record.endpoint;
      const requestUrl = new URL(endpoint, window.location.origin);
      const endpointPrefix = entity === 'product'
        ? '/api/products/'
        : '/api/khata/customers/';
      const temporaryIdText = String(temporaryId);
      if (requestUrl.pathname.startsWith(endpointPrefix)) {
        const remainingPath = requestUrl.pathname.slice(endpointPrefix.length);
        if (remainingPath === temporaryIdText || remainingPath.startsWith(`${temporaryIdText}/`)) {
          requestUrl.pathname = `${endpointPrefix}${serverId}${remainingPath.slice(temporaryIdText.length)}`;
          endpoint = requestUrl.toString();
          changed = true;
        }
      }
      if (changed) {
        await this.offlineDb.db.syncQueue.update(record.id, { endpoint, payload });
      }
    }
  }

  private showSyncMessage(message: string): void {
    if (this.syncMessageTimeout) {
      clearTimeout(this.syncMessageTimeout);
    }
    this.syncMessageSubject.next(message);
    this.syncMessageTimeout = setTimeout(() => this.syncMessageSubject.next(null), 5000);
  }

  private reportSyncError(error: unknown): void {
    const message = error instanceof HttpErrorResponse
      ? error.status === 0
        ? 'Offline records are still waiting for a connection.'
        : error.error?.detail ?? error.error?.message ?? `Sync failed with HTTP ${error.status}.`
      : error instanceof Error ? error.message : 'Offline record sync failed.';
    this.syncErrorSubject.next(String(message));
  }
}

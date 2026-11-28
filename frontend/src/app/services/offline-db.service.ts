import { Injectable } from '@angular/core';
import Dexie, { type Table } from 'dexie';

import type { Product } from './inventory.service';
import type { KhataCustomer } from './khata.service';

export type QueuedRequestMethod = 'POST' | 'PUT';

export interface SyncQueueRecord {
  id?: number;
  endpoint: string;
  method: QueuedRequestMethod;
  payload: unknown;
  timestamp: number;
  description: string;
}

class NaveenKiranaOfflineDatabase extends Dexie {
  products!: Table<Product & { id: number }, number>;
  khataCustomers!: Table<KhataCustomer, number>;
  syncQueue!: Table<SyncQueueRecord, number>;

  constructor() {
    super('NaveenKiranaOfflineDB');
    this.version(1).stores({
      products: 'id, name, brand, category, barcode',
      khataCustomers: 'id, customerName, phoneNumber',
      syncQueue: '++id, endpoint, method, payload, timestamp, description'
    });
  }
}

@Injectable({ providedIn: 'root' })
export class OfflineDbService {
  readonly db = new NaveenKiranaOfflineDatabase();
}

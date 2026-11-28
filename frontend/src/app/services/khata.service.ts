import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable, from, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

import { environment } from '../../environments/environment';
import { OfflineSyncService } from './offline-sync.service';

export type KhataTransactionType = 'UDHAR_GIVEN' | 'PAYMENT_RECEIVED';

export interface KhataCustomer {
  id: number;
  customerName: string;
  phoneNumber: string | null;
  address: string | null;
  creditLimit: number;
  outstandingBalance: number;
  lastUpdated: string;
}

export interface KhataTransaction {
  id: number;
  customerId: number;
  transactionType: KhataTransactionType;
  amount: number;
  notes: string | null;
  transactionDate: string;
}

export interface KhataCustomerRequest {
  customerName: string;
  phoneNumber: string;
  address: string | null;
  creditLimit: number;
}

export interface KhataTransactionRequest {
  transactionType: KhataTransactionType;
  amount: number;
  notes: string | null;
}

export interface KhataCheckoutCreditRequest {
  customerId: number;
  totalAmount: number;
  itemsSummary: string;
  cartItems: Array<{ productId: number; quantity: number }>;
}

@Injectable({ providedIn: 'root' })
export class KhataService {
  private readonly baseUrl = `${environment.apiBaseUrl}/api/khata`;

  constructor(
    private readonly http: HttpClient,
    private readonly offlineSync: OfflineSyncService
  ) {}

  getCustomers(): Observable<KhataCustomer[]> {
    return this.http.get<KhataCustomer[]>(`${this.baseUrl}/customers`, {
      headers: this.authHeaders()
    }).pipe(
      switchMap((customers) => from(this.offlineSync.cacheCustomersSnapshot(customers)).pipe(
        switchMap(() => from(this.offlineSync.getCachedCustomers()))
      )),
      catchError((error: unknown) => {
        if (!(error instanceof HttpErrorResponse) || error.status !== 0) {
          return throwError(() => error);
        }
        return from(this.offlineSync.getCachedCustomers());
      })
    );
  }

  createCustomer(request: KhataCustomerRequest): Observable<KhataCustomer> {
    return this.offlineSync.executeOrQueue<KhataCustomer>(
      `${this.baseUrl}/customers`,
      'POST',
      request,
      `Create Khata customer: ${request.customerName}`
    );
  }

  updateCustomer(customerId: number, request: KhataCustomerRequest): Observable<KhataCustomer> {
    return this.offlineSync.executeOrQueue<KhataCustomer>(
      `${this.baseUrl}/customers/${customerId}`,
      'PUT',
      request,
      `Update Khata customer: ${request.customerName}`
    );
  }

  getTransactions(customerId: number): Observable<KhataTransaction[]> {
    return this.http.get<KhataTransaction[]>(`${this.baseUrl}/customers/${customerId}/transactions`, {
      headers: this.authHeaders()
    }).pipe(
      catchError((error: unknown) => {
        if (!(error instanceof HttpErrorResponse) || error.status !== 0) {
          return throwError(() => error);
        }
        return from(this.offlineSync.getCachedTransactions(customerId));
      })
    );
  }

  createTransaction(customerId: number, request: KhataTransactionRequest): Observable<KhataCustomer> {
    return this.offlineSync.executeOrQueue<KhataCustomer>(
      `${this.baseUrl}/customers/${customerId}/transactions`,
      'POST',
      request,
      `Khata ${request.transactionType === 'UDHAR_GIVEN' ? 'udhar' : 'payment'} for customer ${customerId}`
    );
  }

  checkoutCredit(request: KhataCheckoutCreditRequest): Observable<KhataCustomer> {
    return this.offlineSync.executeOrQueue<KhataCustomer>(
      `${this.baseUrl}/checkout-credit`,
      'POST',
      request,
      `Khata credit checkout for customer ${request.customerId}`
    );
  }

  private authHeaders(): HttpHeaders {
    const token = localStorage.getItem('kirana-auth-token');
    return token && token !== 'demo-token' && token.trim()
      ? new HttpHeaders({ Authorization: `Bearer ${token}` })
      : new HttpHeaders();
  }
}

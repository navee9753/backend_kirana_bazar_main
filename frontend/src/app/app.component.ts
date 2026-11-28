import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterOutlet } from '@angular/router';
import { Subscription } from 'rxjs';

import { OfflineSyncService } from './services/offline-sync.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent implements OnInit, OnDestroy {
  private readonly themeStorageKey = 'kirana-theme';
  private readonly subscriptions = new Subscription();
  isDarkMode = localStorage.getItem(this.themeStorageKey) === 'dark';
  isOnline = navigator.onLine;
  pendingSyncCount = 0;
  syncError: string | null = null;
  syncMessage: string | null = null;

  constructor(private readonly offlineSync: OfflineSyncService) {
    this.applyTheme();
  }

  ngOnInit(): void {
    this.subscriptions.add(this.offlineSync.isOnline$.subscribe((isOnline) => {
      this.isOnline = isOnline;
    }));
    this.subscriptions.add(this.offlineSync.pendingSyncCount$.subscribe({
      next: (count) => this.pendingSyncCount = count,
      error: (error: unknown) => this.syncError = error instanceof Error
        ? error.message
        : 'Unable to read the offline sync queue.'
    }));
    this.subscriptions.add(this.offlineSync.syncError$.subscribe((error) => {
      this.syncError = error;
    }));
    this.subscriptions.add(this.offlineSync.syncMessage$.subscribe((message) => {
      this.syncMessage = message;
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  retrySync(): void {
    void this.offlineSync.processSyncQueue().catch((error: unknown) => {
      this.syncError = error instanceof Error ? error.message : 'Offline record sync failed.';
    });
  }

  toggleDarkMode(): void {
    this.isDarkMode = !this.isDarkMode;
    localStorage.setItem(this.themeStorageKey, this.isDarkMode ? 'dark' : 'light');
    this.applyTheme();
  }

  private applyTheme(): void {
    const root = document.documentElement;
    root.classList.toggle('dark', this.isDarkMode);
    root.setAttribute('data-theme', this.isDarkMode ? 'dark' : 'light');
  }
}

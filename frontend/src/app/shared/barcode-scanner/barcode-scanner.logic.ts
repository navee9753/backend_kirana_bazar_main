import type { BarcodeFormat } from 'barcode-detector/ponyfill';

export const SUPPORTED_BARCODE_FORMATS: BarcodeFormat[] = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128'
];

export type BarcodeReadDecision = 'accepted' | 'pending' | 'invalid' | 'cooldown' | 'latched';

export function hasValidCheckDigit(value: string, format: string): boolean {
  const expectedLength = format === 'ean_13' ? 13 : format === 'ean_8' ? 8 : format === 'upc_a' ? 12 : 0;
  if (!expectedLength) {
    return true;
  }
  if (!new RegExp(`^\\d{${expectedLength}}$`).test(value)) {
    return false;
  }

  const digits = value.split('').map(Number);
  const checkDigit = digits.pop()!;
  const weightedSum = digits.reduce((sum, digit, index) => {
    const weight = (digits.length - index) % 2 === 1 ? 3 : 1;
    return sum + digit * weight;
  }, 0);
  return (10 - weightedSum % 10) % 10 === checkDigit;
}

export class BarcodeReadGate {
  private candidate: { value: string; at: number } | null = null;
  private readonly lastAcceptedAt = new Map<string, number>();
  private latchedValue: string | null = null;
  private missedFrames = 0;

  inspect(value: string, format: string, now: number): BarcodeReadDecision {
    const normalized = value.trim();
    if (!normalized || !hasValidCheckDigit(normalized, format)) {
      this.miss();
      return 'invalid';
    }

    this.missedFrames = 0;
    const acceptedAt = this.lastAcceptedAt.get(normalized);
    if (acceptedAt != null && now - acceptedAt < 1500) {
      this.candidate = null;
      return 'cooldown';
    }
    if (this.latchedValue === normalized) {
      this.candidate = null;
      return 'latched';
    }

    if (this.candidate?.value === normalized && now - this.candidate.at <= 600) {
      this.accept(normalized, now);
      return 'accepted';
    }
    this.candidate = { value: normalized, at: now };
    return 'pending';
  }

  acceptExternal(value: string, now: number): boolean {
    const normalized = value.trim();
    if (!normalized) {
      return false;
    }
    const acceptedAt = this.lastAcceptedAt.get(normalized);
    if ((acceptedAt != null && now - acceptedAt < 1500) || this.latchedValue === normalized) {
      return false;
    }
    this.accept(normalized, now);
    return true;
  }

  miss(): void {
    this.candidate = null;
    this.missedFrames++;
    if (this.missedFrames >= 2) {
      this.latchedValue = null;
    }
  }

  private accept(value: string, now: number): void {
    this.lastAcceptedAt.set(value, now);
    this.latchedValue = value;
    this.candidate = null;
    this.missedFrames = 0;
  }
}

export class HardwareBarcodeBuffer {
  private value = '';
  private lastCharacterAt: number | null = null;
  private static readonly maxInterKeyDelay = 50;
  private static readonly minimumLength = 4;

  push(key: string, now: number): string | null {
    if (key === 'Enter') {
      const result = this.lastCharacterAt != null
        && now - this.lastCharacterAt < HardwareBarcodeBuffer.maxInterKeyDelay
        && this.value.length >= HardwareBarcodeBuffer.minimumLength
        ? this.value
        : null;
      this.reset();
      return result;
    }

    if (key.length !== 1) {
      return null;
    }
    if (this.lastCharacterAt != null && now - this.lastCharacterAt >= HardwareBarcodeBuffer.maxInterKeyDelay) {
      this.value = '';
    }
    this.value += key;
    this.lastCharacterAt = now;
    return null;
  }

  reset(): void {
    this.value = '';
    this.lastCharacterAt = null;
  }
}
import { BarcodeScanDebouncer } from './barcode-scanner.component';

describe('BarcodeScanDebouncer', () => {
  it('ignores the same barcode for 1.5 seconds', () => {
    const debouncer = new BarcodeScanDebouncer();

    expect(debouncer.shouldEmit('123456', 1000)).toBeTrue();
    expect(debouncer.shouldEmit('123456', 2499)).toBeFalse();
    expect(debouncer.shouldEmit('123456', 2500)).toBeTrue();
  });

  it('tracks different barcodes independently and ignores blank values', () => {
    const debouncer = new BarcodeScanDebouncer();

    expect(debouncer.shouldEmit('123456', 1000)).toBeTrue();
    expect(debouncer.shouldEmit('654321', 1100)).toBeTrue();
    expect(debouncer.shouldEmit('123456', 1200)).toBeFalse();
    expect(debouncer.shouldEmit('   ', 1300)).toBeFalse();
  });
});
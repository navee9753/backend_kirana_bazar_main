import { BarcodeReadGate, HardwareBarcodeBuffer, hasValidCheckDigit } from './barcode-scanner.logic';

describe('barcode check digits', () => {
  it('validates EAN-13', () => {
    expect(hasValidCheckDigit('4006381333931', 'ean_13')).toBeTrue();
    expect(hasValidCheckDigit('4006381333932', 'ean_13')).toBeFalse();
  });

  it('validates EAN-8', () => {
    expect(hasValidCheckDigit('96385074', 'ean_8')).toBeTrue();
    expect(hasValidCheckDigit('96385075', 'ean_8')).toBeFalse();
  });

  it('validates UPC-A', () => {
    expect(hasValidCheckDigit('036000291452', 'upc_a')).toBeTrue();
    expect(hasValidCheckDigit('036000291453', 'upc_a')).toBeFalse();
  });
});

describe('BarcodeReadGate', () => {
  it('requires two matching detections within 600ms', () => {
    const gate = new BarcodeReadGate();

    expect(gate.inspect('4006381333931', 'ean_13', 1000)).toBe('pending');
    expect(gate.inspect('4006381333931', 'ean_13', 1600)).toBe('accepted');
  });

  it('does not accept a stationary code repeatedly and permits it after removal and cooldown', () => {
    const gate = new BarcodeReadGate();
    gate.inspect('4006381333931', 'ean_13', 100);
    expect(gate.inspect('4006381333931', 'ean_13', 150)).toBe('accepted');
    expect(gate.inspect('4006381333931', 'ean_13', 1700)).toBe('latched');
    gate.miss();
    gate.miss();
    expect(gate.inspect('4006381333931', 'ean_13', 1701)).toBe('pending');
    expect(gate.inspect('4006381333931', 'ean_13', 1710)).toBe('accepted');
  });

  it('rejects a code during cooldown even after a different code is accepted', () => {
    const gate = new BarcodeReadGate();
    gate.acceptExternal('A12345', 100);
    gate.acceptExternal('B12345', 200);

    expect(gate.inspect('A12345', 'code_128', 1000)).toBe('cooldown');
    expect(gate.inspect('A12345', 'code_128', 1700)).toBe('pending');
    expect(gate.inspect('A12345', 'code_128', 1710)).toBe('accepted');
  });
});

describe('HardwareBarcodeBuffer', () => {
  it('emits a fast keyboard-wedge scan when Enter arrives', () => {
    const buffer = new HardwareBarcodeBuffer();
    const code = '4006381333931';
    [...code].forEach((character, index) => buffer.push(character, index * 10));

    expect(buffer.push('Enter', code.length * 10 + 10)).toBe(code);
  });

  it('does not emit slowly typed characters', () => {
    const buffer = new HardwareBarcodeBuffer();
    const code = '4006381333931';
    [...code].forEach((character, index) => buffer.push(character, index * 100));

    expect(buffer.push('Enter', code.length * 100 + 10)).toBeNull();
  });
});
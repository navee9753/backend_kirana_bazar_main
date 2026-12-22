import { CommonModule } from '@angular/common';
import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BrowserMultiFormatReader, IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

export class BarcodeScanDebouncer {
  private readonly lastReadAt = new Map<string, number>();

  shouldEmit(value: string, now = Date.now()): boolean {
    const code = value.trim();
    if (!code) {
      return false;
    }
    const lastRead = this.lastReadAt.get(code);
    if (lastRead != null && now - lastRead < 1500) {
      return false;
    }
    this.lastReadAt.set(code, now);
    return true;
  }
}

@Component({
  selector: 'app-barcode-scanner',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './barcode-scanner.component.html',
  styleUrls: ['./barcode-scanner.component.css']
})
export class BarcodeScannerComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() continuous = false;
  @Input() paused = false;
  @Output() readonly scanned = new EventEmitter<string>();
  @ViewChild('videoElement') private videoElement?: ElementRef<HTMLVideoElement>;

  scannerActive = false;
  scannerStarting = false;
  manualBarcode = '';
  scannerError = '';
  readonly debounce = new BarcodeScanDebouncer();

  private readonly reader = new BrowserMultiFormatReader(this.createHints(), { delayBetweenScanAttempts: 250 });
  private controls: IScannerControls | null = null;
  private cameraRequestId = 0;
  private destroyed = false;
  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.stopCamera();
    }
  };

  ngAfterViewInit(): void {
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['paused']?.currentValue) {
      this.stopCamera();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.stopCamera();
  }

  async toggleCamera(): Promise<void> {
    if (this.scannerActive) {
      this.stopCamera();
      return;
    }
    await this.startCamera();
  }

  submitManualBarcode(event?: Event): void {
    event?.preventDefault();
    this.emitBarcode(this.manualBarcode);
    this.manualBarcode = '';
  }

  private async startCamera(): Promise<void> {
    if (this.paused || !this.videoElement || this.scannerActive || this.scannerStarting) {
      return;
    }
    // Camera access requires HTTPS outside localhost; deployed Vercel URLs must use HTTPS.
    if (!window.isSecureContext && location.hostname !== 'localhost') {
      this.scannerError = 'Camera needs HTTPS. Open this page over HTTPS or use the barcode text field.';
      return;
    }

    this.scannerError = '';
    this.scannerStarting = true;
    const requestId = ++this.cameraRequestId;
    try {
      const video = this.videoElement.nativeElement;
      const controls = await this.reader.decodeFromConstraints(
        { audio: false, video: { facingMode: { ideal: 'environment' } } },
        video,
        (result) => {
          if (result) {
            this.emitBarcode(result.getText());
          }
        }
      );
      if (requestId !== this.cameraRequestId || document.hidden || this.paused || this.destroyed) {
        controls.stop();
        if (video.srcObject instanceof MediaStream) {
          video.srcObject.getTracks().forEach((track) => track.stop());
          video.srcObject = null;
        }
        this.scannerStarting = false;
        return;
      }
      this.controls = controls;
      this.scannerActive = true;
      this.scannerStarting = false;
    } catch (error) {
      if (requestId === this.cameraRequestId && !this.destroyed) {
        this.scannerError = this.cameraErrorMessage(error);
      }
      this.scannerStarting = false;
      this.stopCamera();
    }
  }

  private emitBarcode(value: string): void {
    const barcode = value.trim();
    if (!this.debounce.shouldEmit(barcode)) {
      return;
    }
    this.playFeedback();
    if (!this.continuous) {
      this.stopCamera();
    }
    this.scanned.emit(barcode);
  }

  private stopCamera(): void {
    this.cameraRequestId++;
    this.controls?.stop();
    this.controls = null;
    const video = this.videoElement?.nativeElement;
    if (video?.srcObject instanceof MediaStream) {
      video.srcObject.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    }
    this.scannerActive = false;
    this.scannerStarting = false;
  }

  private createHints(): Map<DecodeHintType, any> {
    const hints = new Map<DecodeHintType, any>();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.EAN_13,
      BarcodeFormat.EAN_8,
      BarcodeFormat.UPC_A,
      BarcodeFormat.UPC_E,
      BarcodeFormat.CODE_128,
      BarcodeFormat.CODE_39,
      BarcodeFormat.QR_CODE
    ]);
    hints.set(DecodeHintType.TRY_HARDER, true);
    return hints;
  }

  private cameraErrorMessage(error: unknown): string {
    const name = error instanceof DOMException ? error.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Camera permission denied. Allow camera access in your browser settings.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      return 'No camera found. Use the barcode text field instead.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Camera is in use by another app. Close it and try again.';
    }
    if (name === 'SecurityError') {
      return 'Camera needs HTTPS. Open this page over HTTPS or use the barcode text field.';
    }
    return 'Could not start the camera. Check browser permissions or type the barcode below.';
  }

  private playFeedback(): void {
    try {
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = 880;
      gain.gain.value = 0.08;
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start();
      oscillator.stop(audio.currentTime + 0.08);
      oscillator.onended = () => void audio.close();
    } catch {
      // Audio feedback is optional when the browser blocks Web Audio.
    }
    if ('vibrate' in navigator) {
      navigator.vibrate(80);
    }
  }
}
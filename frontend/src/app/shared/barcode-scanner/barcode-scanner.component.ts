import { CommonModule } from '@angular/common';
import { AfterViewInit, Component, ElementRef, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BarcodeDetector, type BarcodeFormat, type DetectedBarcode } from 'barcode-detector/ponyfill';

import { BarcodeReadGate, SUPPORTED_BARCODE_FORMATS } from './barcode-scanner.logic';

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
	focusMode?: string[];
	torch?: boolean;
	zoom?: { min: number; max: number; step?: number };
}

interface BarcodeDetectorApi {
	detect(source: HTMLCanvasElement): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorConstructor = new (options: { formats: BarcodeFormat[] }) => BarcodeDetectorApi;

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
	debugOpen = false;
	torchAvailable = false;
	torchEnabled = false;
	zoomAvailable = false;
	zoom = 1;
	zoomMin = 1;
	zoomMax = 1;
	readonly scanFlash = signal(false);
	readonly resolution = signal('Not started');
	readonly detectorUsed = signal('Not started');
	readonly lastRawValue = signal('—');
	readonly lastFormat = signal('—');
	readonly scansPerSecond = signal(0);
	readonly lastError = signal('—');

	private readonly readGate = new BarcodeReadGate();
	private stream: MediaStream | null = null;
	private track: MediaStreamTrack | null = null;
	private scanCanvas?: HTMLCanvasElement;
	private frameRequest: number | null = null;
	private cameraRequestId = 0;
	private cameraRequestPending = false;
	private restartWhenVisible = false;
	private destroyed = false;
	private flashTimeout: ReturnType<typeof setTimeout> | null = null;

	private readonly handleVisibilityChange = (): void => {
		if (document.visibilityState === 'hidden') {
			this.restartWhenVisible = this.scannerActive || this.scannerStarting || this.cameraRequestPending;
			this.stopCamera();
		} else if (this.restartWhenVisible && !this.paused && !this.cameraRequestPending && !this.destroyed) {
			this.restartWhenVisible = false;
			void this.startCamera();
		}
	};

	constructor(private readonly zone: NgZone) {}

	ngAfterViewInit(): void {
		document.addEventListener('visibilitychange', this.handleVisibilityChange);
	}

	ngOnChanges(changes: SimpleChanges): void {
		if (changes['paused']?.currentValue) {
			this.restartWhenVisible = false;
			this.stopCamera();
		}
	}

	ngOnDestroy(): void {
		this.destroyed = true;
		this.restartWhenVisible = false;
		document.removeEventListener('visibilitychange', this.handleVisibilityChange);
		if (this.flashTimeout) {
			clearTimeout(this.flashTimeout);
		}
		this.stopCamera();
	}

	async toggleCamera(): Promise<void> {
		if (this.scannerActive || this.scannerStarting) {
			this.restartWhenVisible = false;
			this.stopCamera();
			return;
		}
		await this.startCamera();
	}

	async retryCamera(): Promise<void> {
		this.scannerError = '';
		this.lastError.set('—');
		await this.startCamera();
	}

	submitManualBarcode(event?: Event): void {
		event?.preventDefault();
		event?.stopPropagation();
		this.acceptExternalBarcode(this.manualBarcode);
		this.manualBarcode = '';
	}

	acceptExternalBarcode(value: string): void {
		if (this.paused || !this.readGate.acceptExternal(value, Date.now())) {
			return;
		}
		this.emitAccepted(value.trim());
	}

	async toggleTorch(): Promise<void> {
		if (!this.track || !this.torchAvailable) {
			return;
		}
		const nextValue = !this.torchEnabled;
		try {
			await this.track.applyConstraints({ advanced: [{ torch: nextValue } as MediaTrackConstraintSet] });
			this.torchEnabled = nextValue;
		} catch {
			this.scannerError = 'The camera could not change its torch setting.';
		}
	}

	async applyZoom(value: number): Promise<void> {
		if (!this.track || !this.zoomAvailable || !Number.isFinite(value)) {
			return;
		}
		this.zoom = Math.max(this.zoomMin, Math.min(this.zoomMax, value));
		try {
			await this.track.applyConstraints({ advanced: [{ zoom: this.zoom } as MediaTrackConstraintSet] });
		} catch {
			this.scannerError = 'The camera could not change its zoom setting.';
		}
	}

	private async startCamera(): Promise<void> {
		if (this.paused || !this.videoElement || this.scannerActive || this.scannerStarting || this.cameraRequestPending || this.destroyed) {
			return;
		}
		// Camera access requires HTTPS outside localhost; deployed Vercel URLs must use HTTPS.
		if (!window.isSecureContext && location.hostname !== 'localhost') {
			this.setCameraError('Camera needs HTTPS. Open this page over HTTPS or use a barcode reader.');
			return;
		}
		if (!navigator.mediaDevices?.getUserMedia) {
			this.setCameraError('Camera needs HTTPS. Open this page over HTTPS or use a barcode reader.');
			return;
		}

		this.scannerError = '';
		this.lastError.set('—');
		this.scannerStarting = true;
		this.cameraRequestPending = true;
		const requestId = ++this.cameraRequestId;
		let acquiredStream: MediaStream | null = null;
		try {
			const [{ detector, engine }, stream] = await Promise.all([
				Promise.resolve().then(() => this.createDetector()),
				navigator.mediaDevices.getUserMedia({
					audio: false,
					video: {
						facingMode: { ideal: 'environment' },
						width: { ideal: 1920 },
						height: { ideal: 1080 },
						frameRate: { ideal: 30 }
					}
				})
			]);
			acquiredStream = stream;
			this.detectorUsed.set(engine);
			this.cameraRequestPending = false;
			if (requestId !== this.cameraRequestId || this.paused || this.destroyed || document.visibilityState === 'hidden') {
				this.stopStream(stream);
				this.finishCancelledStart();
				return;
			}

			const video = this.videoElement.nativeElement;
			this.stream = stream;
			this.track = stream.getVideoTracks()[0] ?? null;
			video.srcObject = stream;
			await video.play();
			await this.configureTrack(this.track);
			if (requestId !== this.cameraRequestId || this.paused || this.destroyed) {
				this.stopCamera();
				this.finishCancelledStart();
				return;
			}

			this.scannerActive = true;
			this.scannerStarting = false;
			this.zone.runOutsideAngular(() => this.startScanLoop(video, detector, requestId));
		} catch (error) {
			if (acquiredStream) {
				this.stopStream(acquiredStream);
			}
			this.cameraRequestPending = false;
			if (requestId === this.cameraRequestId && !this.destroyed) {
				this.setCameraError(this.cameraErrorMessage(error));
			}
			this.stopCamera();
			this.finishCancelledStart();
		}
	}

	private async configureTrack(track: MediaStreamTrack | null): Promise<void> {
		if (!track) {
			return;
		}
		try {
			const capabilities = track.getCapabilities() as ExtendedTrackCapabilities;
			this.torchAvailable = capabilities.torch === true;
			this.torchEnabled = false;
			const zoomCapability = capabilities.zoom;
			this.zoomAvailable = !!zoomCapability && Number.isFinite(zoomCapability.max) && zoomCapability.max > 1;
			this.zoomMin = zoomCapability ? Math.max(1, zoomCapability.min) : 1;
			this.zoomMax = this.zoomAvailable ? zoomCapability!.max : 1;
			this.zoom = this.zoomAvailable ? this.zoomMin : 1;
			if (capabilities.focusMode?.includes('continuous')) {
				try {
					await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] });
				} catch {
					// Continuous autofocus is optional on unsupported cameras.
				}
			}
		} catch {
			this.torchAvailable = false;
			this.zoomAvailable = false;
		}
	}

	private createDetector(): { detector: BarcodeDetectorApi; engine: string } {
		const nativeConstructor = (globalThis as typeof globalThis & {
			BarcodeDetector?: BarcodeDetectorConstructor;
		}).BarcodeDetector;
		if (nativeConstructor) {
			return {
				detector: new nativeConstructor({ formats: SUPPORTED_BARCODE_FORMATS }),
				engine: 'Native BarcodeDetector'
			};
		}
		return {
			detector: new BarcodeDetector({ formats: SUPPORTED_BARCODE_FORMATS }),
			engine: 'WASM ponyfill'
		};
	}

	private startScanLoop(video: HTMLVideoElement, detector: BarcodeDetectorApi, requestId: number): void {
		const minimumDecodeInterval = 1000 / 12;
		let lastDecodeAt = 0;
		let decodeInFlight = false;
		let attempts = 0;
		let statsWindowStart = 0;
		const frame = (timestamp: number): void => {
			if (requestId !== this.cameraRequestId || !this.stream || this.destroyed) {
				return;
			}
			if (!statsWindowStart) {
				statsWindowStart = timestamp;
			}
			if (timestamp - statsWindowStart >= 1000) {
				this.scansPerSecond.set(attempts);
				attempts = 0;
				statsWindowStart = timestamp;
			}
			if (!decodeInFlight && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && timestamp - lastDecodeAt >= minimumDecodeInterval) {
				lastDecodeAt = timestamp;
				attempts++;
				decodeInFlight = true;
				void this.detectCroppedFrame(video, detector)
					.catch((error: unknown) => {
						this.readGate.miss();
						this.lastError.set(this.errorText(error));
					})
					.finally(() => { decodeInFlight = false; });
			}
			this.frameRequest = requestAnimationFrame(frame);
		};
		this.frameRequest = requestAnimationFrame(frame);
	}

	private async detectCroppedFrame(video: HTMLVideoElement, detector: BarcodeDetectorApi): Promise<void> {
		const sourceWidth = video.videoWidth;
		const sourceHeight = video.videoHeight;
		const cropWidth = Math.round(sourceWidth * 0.8);
		const cropHeight = Math.round(sourceHeight * 0.4);
		const canvas = this.getScanCanvas(cropWidth, cropHeight);
		const context = canvas.getContext('2d', { alpha: false });
		if (!context) {
			throw new Error('Could not prepare the scan frame.');
		}
		context.drawImage(video, Math.round(sourceWidth * 0.1), Math.round(sourceHeight * 0.3), cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
		this.resolution.set(`${sourceWidth} × ${sourceHeight}`);
		const results = await detector.detect(canvas);
		const result = results[0];
		if (!result) {
			this.readGate.miss();
			return;
		}

		this.lastRawValue.set(result.rawValue || '—');
		this.lastFormat.set(result.format || 'unknown');
		if (this.readGate.inspect(result.rawValue, result.format, Date.now()) === 'accepted') {
			this.zone.run(() => this.emitAccepted(result.rawValue));
		}
	}

	private getScanCanvas(width: number, height: number): HTMLCanvasElement {
		const canvas = this.scanCanvas ??= document.createElement('canvas');
		if (canvas.width !== width) {
			canvas.width = width;
		}
		if (canvas.height !== height) {
			canvas.height = height;
		}
		return canvas;
	}

	private emitAccepted(value: string): void {
		this.flashScanBox();
		this.playFeedback();
		this.scanned.emit(value);
		if (!this.continuous) {
			this.restartWhenVisible = false;
			this.stopCamera();
		}
	}

	private flashScanBox(): void {
		this.scanFlash.set(true);
		if (this.flashTimeout) {
			clearTimeout(this.flashTimeout);
		}
		this.flashTimeout = setTimeout(() => {
			this.scanFlash.set(false);
			this.flashTimeout = null;
		}, 180);
	}

	private stopCamera(): void {
		this.cameraRequestId++;
		if (this.frameRequest != null) {
			cancelAnimationFrame(this.frameRequest);
			this.frameRequest = null;
		}
		const stream = this.stream;
		this.stream = null;
		this.track = null;
		if (stream) {
			this.stopStream(stream);
		}
		const video = this.videoElement?.nativeElement;
		if (video) {
			if (video.srcObject instanceof MediaStream) {
				this.stopStream(video.srcObject);
			}
			video.srcObject = null;
		}
		this.scannerActive = false;
		this.scannerStarting = false;
		this.torchAvailable = false;
		this.torchEnabled = false;
		this.zoomAvailable = false;
		this.zoom = 1;
		this.resolution.set('Not started');
	}

	private stopStream(stream: MediaStream): void {
		stream.getTracks().forEach((track) => track.stop());
	}

	private finishCancelledStart(): void {
		this.cameraRequestPending = false;
		this.scannerStarting = false;
		if (this.restartWhenVisible && document.visibilityState === 'visible' && !this.paused && !this.destroyed) {
			this.restartWhenVisible = false;
			void this.startCamera();
		}
	}

	private cameraErrorMessage(error: unknown): string {
		const name = error instanceof DOMException
			? error.name
			: typeof error === 'object' && error !== null && 'name' in error
				? String(error.name)
				: '';
		if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
			return 'Camera permission denied. Allow camera access in your browser settings.';
		}
		if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
			return 'No camera found. Connect a camera or use the barcode text field.';
		}
		if (name === 'NotReadableError' || name === 'TrackStartError') {
			return 'Camera is in use by another app. Close it and try again.';
		}
		if (name === 'SecurityError') {
			return 'Camera needs HTTPS. Open this page over HTTPS or use a barcode reader.';
		}
		return this.errorText(error);
	}

	private setCameraError(message: string): void {
		this.scannerError = message;
		this.lastError.set(message);
	}

	private errorText(error: unknown): string {
		return error instanceof Error ? error.message : 'Camera scanning failed. Try again or type the barcode.';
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
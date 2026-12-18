/**
 * QR decoding for the scanner. Uses the browser's own BarcodeDetector where it reads QR codes
 * (Chrome on Android, macOS and ChromeOS); everywhere else jsQR, loaded only when a scan starts
 * so it never weighs on the first page load.
 */

type Source = HTMLVideoElement | ImageBitmap;

interface NativeDetector {
  detect(source: Source): Promise<{ rawValue: string }[]>;
}
interface NativeDetectorClass {
  new (opts: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
}

export interface QrDecoder {
  engine: 'native' | 'jsqr';
  /** The first QR code's text in `source`, or null when none is readable. */
  decode(source: Source): Promise<string | null>;
}

const MAX_SIDE = 800;

function sourceSize(source: Source): { w: number; h: number } {
  return source instanceof HTMLVideoElement ? { w: source.videoWidth, h: source.videoHeight } : { w: source.width, h: source.height };
}

async function nativeDecoder(): Promise<QrDecoder | null> {
  const Detector = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (!Detector) return null;
  try {
    if (!(await Detector.getSupportedFormats()).includes('qr_code')) return null;
    const detector = new Detector({ formats: ['qr_code'] });
    return {
      engine: 'native',
      decode: async (source) => {
        const { w, h } = sourceSize(source);
        if (!w || !h) return null;
        const found = await detector.detect(source);
        return found[0]?.rawValue ?? null;
      },
    };
  } catch {
    return null;
  }
}

async function jsqrDecoder(): Promise<QrDecoder> {
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas is not available in this browser.');
  return {
    engine: 'jsqr',
    decode: async (source) => {
      const { w, h } = sourceSize(source);
      if (!w || !h) return null;
      const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
    },
  };
}

export async function createQrDecoder(): Promise<QrDecoder> {
  return (await nativeDecoder()) ?? jsqrDecoder();
}

export const cameraScanSupported = (): boolean => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

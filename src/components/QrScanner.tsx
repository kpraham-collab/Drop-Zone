import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, CameraOff } from 'lucide-react';

interface QrScannerProps {
  onScan: (decodedText: string) => void;
  onClose?: () => void;
}

export function QrScanner({ onScan, onClose }: QrScannerProps) {
  const containerId = useRef(`qr-reader-${Math.random().toString(36).slice(2, 9)}`);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);

  useEffect(() => {
    let mounted = true;
    const scanner = new Html5Qrcode(containerId.current);
    scannerRef.current = scanner;

    scanner
      .start(
        { facingMode: 'environment' },
        { fps: 15, qrbox: { width: 250, height: 250 }, aspectRatio: 1.0 },
        (decodedText) => {
          if (!mounted) return;
          scanner
            .stop()
            .catch(() => {})
            .finally(() => {
              onScan(decodedText);
            });
        },
        () => {
          // Ignore per-frame scan misses
        }
      )
      .then(() => {
        if (mounted) setStarting(false);
      })
      .catch((err) => {
        if (!mounted) return;
        setStarting(false);
        setError(
          err instanceof Error
            ? err.message
            : 'Camera access denied or unavailable. Use Paste Code instead.'
        );
      });

    return () => {
      mounted = false;
      if (scanner.isScanning) {
        scanner.stop().catch(() => {});
      }
    };
  }, [onScan]);

  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-medium">
          <Camera className="w-4 h-4 text-zinc-500" />
          <span>Point camera at QR code</span>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            Close
          </button>
        )}
      </div>

      {starting && !error && (
        <div className="text-xs text-zinc-500 text-center py-6">Starting camera…</div>
      )}

      {error ? (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 text-xs">
          <CameraOff className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : (
        <div
          id={containerId.current}
          className="w-full max-w-xs mx-auto overflow-hidden rounded-lg"
        />
      )}
    </div>
  );
}

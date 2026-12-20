import { useEffect, useRef, useState } from 'react';
import { cameraAvailable, cameraErrorMessage, detectBarcodes, detectInFile } from '../../barcode/scanner.ts';
import { logEvent } from '../../lib/log.ts';
import { errorMessage } from '../format.ts';
import { Dialog } from './Dialog.tsx';

/**
 * Camera barcode scan (push the button, point, done) with "scan from photo" for devices without
 * a camera. Calls onCode once with the first code read.
 */
export function ScanButton({ onCode, label = 'Scan' }: { onCode: (code: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn shrink-0" onClick={() => setOpen(true)} aria-label="Scan barcode with camera or photo" title="Scan barcode">
        ▥ {label}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Scan barcode">
        {open && (
          <Scanner
            onCode={(c) => {
              setOpen(false);
              onCode(c);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState(cameraAvailable() ? 'Starting camera…' : 'No camera API in this browser.');
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);

  useEffect(() => {
    if (!cameraAvailable()) return;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const tick = async () => {
      const v = video.current;
      if (stopped || done.current || !v) return;
      if (v.readyState >= 2 && v.videoWidth) {
        try {
          const { codes } = await detectBarcodes(await createImageBitmap(v));
          if (codes[0] && !done.current && !stopped) {
            done.current = true;
            navigator.vibrate?.(60);
            onCode(codes[0].value);
            return;
          }
        } catch (err) {
          setError(`Barcode reader failed: ${errorMessage(err)}`);
          logEvent('error', 'barcode', errorMessage(err));
          return;
        }
      }
      timer = setTimeout(() => void tick(), 200);
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        if (video.current) {
          video.current.srcObject = stream;
          await video.current.play();
        }
        setStatus('Point the camera at the barcode.');
        void tick();
      } catch (err) {
        setError(cameraErrorMessage(err));
        setStatus('');
      }
    })();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);

  const fromPhoto = async (file: File) => {
    setError(null);
    try {
      const { codes } = await detectInFile(file);
      if (codes[0]) onCode(codes[0].value);
      else setError('No barcode found in that photo. Try a sharper, closer photo.');
    } catch (err) {
      setError(`Could not read the photo: ${errorMessage(err)}`);
    }
  };

  return (
    <div className="space-y-2">
      {cameraAvailable() && !error && <video ref={video} className="aspect-video w-full rounded bg-black object-cover" muted playsInline />}
      {status && <p className="text-sm text-slate-600" role="status">{status}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <label className="btn">
        Scan from a photo…
        <input
          type="file"
          accept="image/*"
          className="sr-only"
          data-testid="barcode-photo"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void fromPhoto(f);
          }}
        />
      </label>
    </div>
  );
}

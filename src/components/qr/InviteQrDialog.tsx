import { useMemo, useState } from 'react';
import { Check, Copy, Download, QrCode } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { inviteLink, qrMatrix, qrPath } from '@/lib/qr';

const MARGIN = 4;

function downloadPng(matrix: boolean[][], peerId: string): void {
  const cell = 10;
  const size = (matrix.length + MARGIN * 2) * cell;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000000';
  matrix.forEach((row, r) => row.forEach((dark, c) => dark && ctx.fillRect((c + MARGIN) * cell, (r + MARGIN) * cell, cell, cell)));
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sprintora-${peerId}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
}

/** Shows this device's invite link as a QR code, for someone nearby to scan. */
export function InviteQrDialog({ peerId }: { peerId: string | null }) {
  const [copied, setCopied] = useState(false);
  const link = peerId ? inviteLink(peerId) : '';
  const matrix = useMemo(() => (link ? qrMatrix(link) : null), [link]);
  const side = matrix ? matrix.length + MARGIN * 2 : 0;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={!peerId} data-testid="show-qr" aria-label="Show QR code">
          <QrCode />
          QR
        </Button>
      </DialogTrigger>
      <DialogContent data-testid="invite-qr">
        <DialogHeader>
          <DialogTitle>Scan to connect</DialogTitle>
          <DialogDescription>
            Scanning opens your invite link with your ID filled in. Nothing connects until they press Connect and you accept the request.
          </DialogDescription>
        </DialogHeader>
        {matrix && (
          <div className="mx-auto w-full max-w-[280px] rounded-lg bg-white p-2">
            <svg viewBox={`0 0 ${side} ${side}`} role="img" aria-label={`QR code for ${link}`} data-testid="qr-svg" shapeRendering="crispEdges" className="block h-auto w-full">
              <rect width={side} height={side} fill="#fff" />
              <path d={qrPath(matrix, MARGIN)} fill="#000" />
            </svg>
          </div>
        )}
        <p className="truncate rounded-md border bg-elevated px-3 py-2 text-center font-mono text-xs text-muted-foreground select-all" data-testid="qr-link" title={link}>
          {link}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={() => void copy()}>
            {copied ? <Check className="text-success" /> : <Copy />}
            {copied ? 'Copied' : 'Copy link'}
          </Button>
          <Button variant="outline" onClick={() => matrix && peerId && downloadPng(matrix, peerId)} data-testid="download-qr">
            <Download />
            Save image
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Your ID belongs to this tab. A saved image stops working once you close it.</p>
      </DialogContent>
    </Dialog>
  );
}

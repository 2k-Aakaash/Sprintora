import { ShieldAlert } from 'lucide-react';

export function Blocker({ secureContext, webrtc }: { secureContext: boolean; webrtc: boolean }) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex max-w-md flex-col gap-3 rounded-xl border bg-card p-6">
        <ShieldAlert className="size-6 text-warning" />
        <h1 className="text-lg font-semibold">Sprintora can’t run here</h1>
        {!secureContext ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            This page was opened over plain HTTP. Browsers allow the features Sprintora needs (encryption, file storage) only on secure pages. Open it over{' '}
            <strong className="text-foreground">https://</strong>, or on <strong className="text-foreground">localhost</strong> during development.
          </p>
        ) : !webrtc ? (
          <p className="text-sm leading-relaxed text-muted-foreground">This browser does not support WebRTC data channels. Use a current version of Chrome, Edge, Firefox or Safari.</p>
        ) : null}
      </div>
    </main>
  );
}

export function Blocker({ secureContext, webrtc }: { secureContext: boolean; webrtc: boolean }) {
  return (
    <main className="blocker">
      <div className="card">
        <h1>Sprintora can’t run here</h1>
        {!secureContext ? (
          <p>
            This page was opened over plain HTTP. Browsers allow the features Sprintora needs (encryption, file storage)
            only on secure pages. Open it over <strong>https://</strong>, or on <strong>localhost</strong> during development.
          </p>
        ) : !webrtc ? (
          <p>This browser does not support WebRTC data channels. Use a current version of Chrome, Edge, Firefox or Safari.</p>
        ) : null}
      </div>
    </main>
  );
}

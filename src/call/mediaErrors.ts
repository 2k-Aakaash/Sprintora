export type MediaSource = 'mic' | 'camera' | 'screen';

const NOUN: Record<MediaSource, string> = { mic: 'microphone', camera: 'camera', screen: 'screen sharing' };

export function isMediaError(err: unknown, name: string): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === name;
}

/** Turns getUserMedia / getDisplayMedia failures into a sentence a user can act on. */
export function describeMediaError(err: unknown, source: MediaSource): string {
  const noun = NOUN[source];
  const name = typeof err === 'object' && err !== null ? String((err as { name?: unknown }).name ?? '') : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return source === 'screen'
        ? 'Screen sharing was not allowed.'
        : `Access to the ${noun} was blocked. Allow it in the browser’s site settings (the icon next to the address) and try again.`;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return `No ${noun} was found.`;
    case 'NotReadableError':
    case 'TrackStartError':
      return `The ${noun} is in use by another app or could not be started.`;
    case 'OverconstrainedError':
      return `The selected ${noun} is not available any more. Choose another one.`;
    case 'SecurityError':
      return `The ${noun} can only be used on a secure (HTTPS) page.`;
    case 'AbortError':
      return `Starting the ${noun} was interrupted.`;
    default:
      return `Could not start the ${noun}.`;
  }
}

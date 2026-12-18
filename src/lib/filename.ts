const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const MAX_NAME_LENGTH = 200;

/**
 * Turns a filename received from a peer into something safe to suggest for saving.
 *  - strips directory components (both separators), so a name cannot point elsewhere;
 *  - removes control characters and characters invalid on common file systems;
 *  - removes bidirectional-override characters used to disguise extensions
 *    (e.g. "invoice\u202Efdp.exe" displays as "invoiceexe.pdf");
 *  - avoids hidden, empty and Windows-reserved names;
 *  - caps the length while keeping the extension.
 */
export function sanitizeFilename(input: string): string {
  let name = String(input).normalize('NFC');
  name = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  name = name.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  name = name.replace(/[<>:"|?*]/g, '_');
  name = name.trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  if (!name) name = 'file';

  if (name.length > MAX_NAME_LENGTH) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = name.slice(0, MAX_NAME_LENGTH - ext.length) + ext;
  }
  return name;
}

/** Accepts "type/subtype" (optionally with parameters). Anything else becomes octet-stream. */
export function sanitizeMimeType(input: unknown): string {
  if (typeof input !== 'string' || input.length > 127) return 'application/octet-stream';
  const value = input.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(\s*;.*)?$/.test(value)
    ? value.split(';')[0].trim()
    : 'application/octet-stream';
}

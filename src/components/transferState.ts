import type { TransferView } from '@/transfer/types';

/** States after which a transfer no longer changes. */
export const TERMINAL: ReadonlyArray<TransferView['state']> = ['completed', 'rejected', 'cancelled', 'failed'];

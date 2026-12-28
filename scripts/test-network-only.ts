/** Imported first by scripts that spend freely, so they can never do it with real money. */
import { NETWORK } from '../server/config.ts';

if (NETWORK.real) throw new Error('This script only runs on the test network. Unset AXILL_NETWORK.');

import { LedgerError, type Knockout, type Ledger } from "./types";
import { eliminationOrder } from "./order";

/**
 * Records a whole elimination order, in as many calls as the backend needs.
 *
 * Safe to repeat after a dropped connection: what is already recorded is compared with
 * the start of `order` and skipped. If it differs, nothing is sent and OrderMismatch is thrown.
 */
export async function submitOrder(ledger: Ledger, t: number, order: Knockout[]): Promise<void> {
  const recorded = eliminationOrder(await ledger.allEntries(t));
  const same = recorded.every(
    (e, i) => order[i] && e.entryIdx === order[i].entryIdx && e.eliminatedBy === order[i].by
  );
  if (!same) throw new LedgerError("OrderMismatch", "the eliminations already recorded differ from this order");

  for (let i = recorded.length; i < order.length; i += ledger.maxBatch) {
    await ledger.eliminate(t, order.slice(i, i + ledger.maxBatch));
  }
}

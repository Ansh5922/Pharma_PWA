import type { Rational } from '../../domain/qty.ts';
import type { Unit } from '../../domain/units.ts';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { logEvent } from '../../lib/log.ts';
import type { PipelineResult, Proposal } from '../../nlp/pipeline.ts';
import { useBillDraft } from '../../state/bill-draft.ts';
import { useSession } from '../../state/session.ts';
import { errorMessage, stockText } from '../format.ts';
import { navigate } from '../router.ts';
import { toast } from '../toast.ts';
import { toastWithUndo } from '../undo.ts';

/** What the user confirmed on the card: always a product they saw, a quantity and a unit. */
export interface Confirmed {
  proposal: Proposal;
  qty: Rational;
  unit: Unit;
  baseQty: number;
}

const qtyParam = (q: Rational) => (q.d === 1 ? String(q.n) : `${q.n}/${q.d}`);

/** Actor for a command: typed commands are manual entries, spoken ones are voice. Both keep the transcript. */
function actorFor(result: PipelineResult, score: number) {
  const userId = useSession.getState().userId;
  if (!userId) throw new Error('Sign in first');
  return {
    userId,
    source: result.rung === 'typed' ? ('manual' as const) : ('voice' as const),
    transcript: result.text.slice(0, 2000),
    confidence: Math.max(0, Math.min(1, score)),
  };
}

/**
 * The user corrected the matcher (picked something other than the top match, or searched for
 * another product): remember the heard phrase for this product. Aliases are checked first next time.
 */
export async function rememberCorrection(result: PipelineResult, productId: number): Promise<void> {
  if (!result.mention.phrase || result.candidates[0]?.productId === productId) return;
  try {
    await db.call('setAlias', newOpId(), actorFor(result, 1), { phrase: result.text.slice(0, 80), productId });
    toast.info(`Learned: "${result.mention.phrase}" means this product next time.`);
  } catch (err) {
    logEvent('warn', 'command', `could not save alias: ${errorMessage(err)}`);
  }
}

/** Carry out a confirmed write. Returns true when something was done (or handed to a form). */
export async function executeWrite(result: PipelineResult, intent: 'SELL' | 'ADD_STOCK' | 'ADJUST', c: Confirmed, extra: { direction?: 1 | -1 | null; openAdjust?: (c: Confirmed) => void } = {}): Promise<boolean> {
  const p = c.proposal;
  try {
    if (intent === 'SELL') {
      if (result.inBill) {
        // In the bill screen a sale becomes a bill line; stock moves only when the bill is saved.
        useBillDraft.getState().addLine({
          key: crypto.randomUUID(),
          productId: p.productId,
          name: p.name,
          units: p.units,
          unit: c.unit,
          qtyText: qtyParam(c.qty),
          discText: '',
        });
        toast.success(`Added to bill: ${p.name}`);
        return true;
      }
      const opId = newOpId();
      const r = await db.call('quickSale', opId, actorFor(result, p.score), { lines: [{ productId: p.productId, unit: c.unit, qty: c.qty }], note: '' });
      const after = r.lines[0]?.stockAfter ?? 0;
      toastWithUndo(`Sold ${c.baseQty} ${p.baseUnit}${c.baseQty === 1 ? '' : 's'} of ${p.name}. Stock now ${stockText(after, p.units)}.`, opId);
      return true;
    }
    if (intent === 'ADD_STOCK') {
      // Voice never sets batch or expiry: hand over to purchase entry with the product and quantity filled in.
      navigate(`/purchases/new?product=${p.productId}&qty=${encodeURIComponent(qtyParam(c.qty))}&unit=${c.unit}`);
      toast.info('Enter the batch, expiry and rate, then Save.');
      return true;
    }
    // ADJUST: the dialog asks for the batch and the reason.
    extra.openAdjust?.(c);
    return true;
  } catch (err) {
    toast.error(errorMessage(err));
    return false;
  }
}

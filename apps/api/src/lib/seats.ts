/**
 * Seats of a multi-model mesa (Consejo, Mezcla). The same model may sit
 * several times: in the Council each seat gets its own
 * angle, in Mezcla each seat answers as its own instance. A seat is therefore
 * identified by a SEAT ID, never by its model id:
 *
 *   first seat of a model  → the model id itself      («claude-haiku-5-5»)
 *   second, third…         → model id + «#n»          («claude-haiku-5-5#2»)
 *
 * The first seat keeping the bare model id makes every stored Council config,
 * council turn and Mezcla message (written when seats were model ids) read as
 * seats unchanged. The wire and the database keep the field names they had
 * (`modelId`, `winnerModelId`, `targetModelId` hold seat ids); the real model
 * travels as `model` and is always recoverable with `seatModelId`.
 * The web mirrors these rules in `apps/web/src/lib/seating.ts`.
 */

/** The most seats a multi-model mesa has (the API's guardrail). */
export const MAX_SEATS = 8;
/** The fewest seats a Council deliberates with. */
export const MIN_COUNCIL_SEATS = 2;

const SUFFIX = /#(\d+)$/;

/** Seat ids for models in seating order (duplicates numbered from 2). */
export function seatIdsFor(models: ReadonlyArray<{ modelId: string }>): string[] {
  const seen = new Map<string, number>();
  return models.map(({ modelId }) => {
    const n = (seen.get(modelId) ?? 0) + 1;
    seen.set(modelId, n);
    return n === 1 ? modelId : `${modelId}#${n}`;
  });
}

/** The model a seat id belongs to. */
export function seatModelId(seatId: string): string {
  return seatId.replace(SUFFIX, '');
}

/** Attaches seat ids, in order. */
export function withSeatIds<T extends { modelId: string }>(
  models: readonly T[]
): Array<T & { seatId: string }> {
  const ids = seatIdsFor(models);
  return models.map((m, i) => ({ ...m, seatId: ids[i]! }));
}

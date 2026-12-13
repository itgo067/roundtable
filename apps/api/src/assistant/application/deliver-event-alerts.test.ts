import { describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, EventOverride } from '../domain/agenda-types';
import { deliverEventAlerts, eventAlertDedupeKey } from './deliver-event-alerts';

const tz = 'America/Guayaquil';
const NOW = new Date('2026-11-12T14:50:00Z'); // 09:50 local

function ev(over: Partial<AgendaEvent> = {}): AgendaEvent {
  return {
    id: 'e1',
    userId: 'u1',
    title: 'Proveedor',
    notes: null,
    location: 'Oficina',
    start: new Date('2026-11-12T15:00:00Z'), // 10:00 local
    end: new Date('2026-11-12T16:00:00Z'),
    allDay: false,
    timezone: tz,
    rrule: null,
    exdates: [],
    alertsMin: [10],
    conversationId: null,
    source: 'native',
    status: 'confirmed',
    createdAt: new Date('2026-11-01T00:00:00Z'),
    ...over,
  };
}

function deps(events: AgendaEvent[], overrides: EventOverride[] = []) {
  return {
    findCandidates: vi.fn().mockResolvedValue({ events, overrides }),
    createNotification: vi.fn().mockResolvedValue({ id: 'n1', created: true }),
  };
}

describe('deliverEventAlerts', () => {
  it('notifies once per occurrence and offset, keyed for idempotency', async () => {
    const d = deps([ev()]);
    const res = await deliverEventAlerts({ now: NOW }, d);
    expect(res).toEqual({ scanned: 1, sent: 1, failed: 0 });
    expect(d.createNotification).toHaveBeenCalledWith({
      userId: 'u1',
      kind: 'event',
      title: 'Proveedor',
      body: '2026-11-12 10:00 · Oficina',
      dedupeKey: 'event:e1:2026-11-12T15:00:00.000Z:10',
    });
    expect(eventAlertDedupeKey('e1', new Date('2026-11-12T15:00:00Z'), 10)).toBe(
      'event:e1:2026-11-12T15:00:00.000Z:10'
    );
  });

  it('does nothing before the alert time, or long after it (no stale alerts)', async () => {
    const early = deps([ev()]);
    await deliverEventAlerts({ now: new Date('2026-11-12T14:45:00Z') }, early);
    expect(early.createNotification).not.toHaveBeenCalled();
    const late = deps([ev({ alertsMin: [60] })]);
    // The 09:00 alert is 50 minutes old: outside the lookback.
    await deliverEventAlerts({ now: NOW, lookbackMs: 15 * 60_000 }, late);
    expect(late.createNotification).not.toHaveBeenCalled();
  });

  it('expands recurring events and honours exceptions and moved occurrences', async () => {
    const weekly = ev({
      start: new Date('2026-11-05T15:00:00Z'),
      end: null,
      rrule: 'FREQ=WEEKLY',
    });
    const d = deps([weekly]);
    await deliverEventAlerts({ now: NOW }, d);
    expect(d.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: 'event:e1:2026-11-12T15:00:00.000Z:10' })
    );

    const skipped = deps([{ ...weekly, exdates: [new Date('2026-11-12T15:00:00Z')] }]);
    await deliverEventAlerts({ now: NOW }, skipped);
    expect(skipped.createNotification).not.toHaveBeenCalled();

    const moved = deps(
      [weekly],
      [
        {
          eventId: 'e1',
          originalStart: new Date('2026-11-12T15:00:00Z'),
          start: new Date('2026-11-12T18:00:00Z'),
          end: null,
          title: null,
        },
      ]
    );
    await deliverEventAlerts({ now: NOW }, moved);
    expect(moved.createNotification).not.toHaveBeenCalled();
    await deliverEventAlerts({ now: new Date('2026-11-12T17:50:00Z') }, moved);
    expect(moved.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: 'event:e1:2026-11-12T18:00:00.000Z:10',
        body: '2026-11-12 13:00 · Oficina',
      })
    );
  });

  it('keeps going when one notification fails', async () => {
    const d = deps([ev(), ev({ id: 'e2', userId: 'u2' })]);
    d.createNotification.mockRejectedValueOnce(new Error('db'));
    const res = await deliverEventAlerts({ now: NOW }, d);
    expect(res).toEqual({ scanned: 2, sent: 1, failed: 1 });
  });

  it('all-day events alert relative to local midnight', async () => {
    const d = deps([
      ev({
        allDay: true,
        start: new Date('2026-11-13T05:00:00Z'),
        end: null,
        alertsMin: [15 * 60],
      }),
    ]);
    // 15 h before midnight Nov 13 local = 09:00 local Nov 12 = 14:00Z.
    await deliverEventAlerts({ now: new Date('2026-11-12T14:05:00Z') }, d);
    expect(d.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ body: '2026-11-13 · Oficina' })
    );
  });
});

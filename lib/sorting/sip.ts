export type Sip = { holdingId: string; name: string; amountPaise: number; day: number; payeeKey: string | null };
export type SipDebit = { id: string; date: string; amountPaise: number; payeeKey: string | null };
export type SipMatch =
  | { kind: "sure"; holdingId: string }
  | { kind: "first_time"; holdingId: string }
  | { kind: "amount_changed"; holdingId: string }
  | { kind: "several"; holdingIds: string[] };

const DAY_MS = 86_400_000;
const DAYS_BEFORE = 1;
const DAYS_AFTER = 5;

/** One SIP on one of its dates, as days since 1970. It takes one debit. */
type Slot = { id: string; sip: Sip; due: number };

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** The SIP date that a debit falls on, or null. SIP dates are 28 days or more apart, so there is only one. */
function dueDate(sipDay: number, debitDate: string): number | null {
  const debited = dayNumber(debitDate);
  const [year, month] = debitDate.split("-").map(Number) as [number, number];
  for (const offset of [-1, 0, 1]) {
    const lastDay = new Date(Date.UTC(year, month + offset, 0)).getUTCDate();
    const due = Date.UTC(year, month - 1 + offset, Math.min(sipDay, lastDay)) / DAY_MS;
    if (debited >= due - DAYS_BEFORE && debited <= due + DAYS_AFTER) return due;
  }
  return null;
}

function slotOf(sip: Sip, date: string): Slot | null {
  const due = dueDate(sip.day, date);
  return due === null ? null : { id: `${sip.holdingId}|${due}`, sip, due };
}

/** The debit closest to the SIP date, then the earlier one. */
function closest(debits: SipDebit[], slot: Slot): SipDebit {
  const distance = (d: SipDebit) => Math.abs(dayNumber(d.date) - slot.due);
  return [...debits].sort((a, b) => distance(a) - distance(b) || a.date.localeCompare(b.date))[0]!;
}

/** Debits and slots that can only be settled together, because they share a slot with one another. */
function groupBySharedSlots(debits: SipDebit[], slotsOf: (d: SipDebit) => Slot[]) {
  let groups: { members: Set<SipDebit>; slots: Map<string, Slot> }[] = [];
  for (const debit of debits) {
    const own = slotsOf(debit);
    const touching = groups.filter((g) => own.some((s) => g.slots.has(s.id)));
    groups = groups.filter((g) => !touching.includes(g));
    groups.push({
      members: new Set([...touching.flatMap((g) => [...g.members]), debit]),
      slots: new Map([...touching.flatMap((g) => [...g.slots]), ...own.map((s) => [s.id, s] as const)]),
    });
  }
  return groups.map((g) => ({ debits: debits.filter((d) => g.members.has(d)), slots: [...g.slots.values()] }));
}

/** One slot each, in the order given where possible. Null when some debit would be left without one. */
function shareOut(debits: SipDebit[], slots: Slot[], slotsOf: (d: SipDebit) => Slot[]): Map<string, SipDebit> | null {
  const taken = new Map<string, SipDebit>();
  const place = (debit: SipDebit, tried: Set<string>): boolean => {
    const ids = new Set(slotsOf(debit).map((s) => s.id));
    const options = slots.filter((s) => ids.has(s.id));
    const free = options.find((s) => !taken.has(s.id));
    if (free) {
      taken.set(free.id, debit);
      return true;
    }
    for (const { id } of options) {
      if (tried.has(id)) continue;
      tried.add(id);
      if (place(taken.get(id)!, tried)) {
        taken.set(id, debit);
        return true;
      }
    }
    return false;
  };
  return debits.every((d) => place(d, new Set())) ? taken : null;
}

/**
 * Which debit belongs to which SIP. A debit without a match is missing from the result.
 * `saved`: debits already saved to a holding. They use up that SIP's date.
 */
export function matchSips(
  debits: SipDebit[],
  sips: Sip[],
  saved: { holdingId: string; date: string }[],
): Map<string, SipMatch> {
  const result = new Map<string, SipMatch>();
  const used = new Set<string>();
  for (const s of saved) {
    for (const sip of sips) {
      const slot = sip.holdingId === s.holdingId ? slotOf(sip, s.date) : null;
      if (slot) used.add(slot.id);
    }
  }

  const freeSlots = (debit: SipDebit, fits: (sip: Sip) => boolean): Slot[] =>
    sips
      .filter(fits)
      .map((sip) => slotOf(sip, debit.date))
      .filter((s): s is Slot => s !== null && !used.has(s.id));
  const slotsOf = (d: SipDebit) =>
    freeSlots(d, (s) => s.amountPaise === d.amountPaise && (s.payeeKey === null || s.payeeKey === d.payeeKey));
  const assign = (debit: SipDebit, slot: Slot) => {
    used.add(slot.id);
    const known = slot.sip.payeeKey !== null && slot.sip.payeeKey === debit.payeeKey;
    result.set(debit.id, { kind: known ? "sure" : "first_time", holdingId: slot.sip.holdingId });
  };

  let open = [...debits].sort((a, b) => a.date.localeCompare(b.date));

  // Debits that fit one SIP only. Each one settled can leave another with a single choice.
  for (;;) {
    const single = open.map((d) => ({ debit: d, slots: slotsOf(d) })).find(({ slots }) => slots.length === 1);
    if (!single) break;
    const slot = single.slots[0]!;
    const rivals = open.filter((d) => {
      const slots = slotsOf(d);
      return slots.length === 1 && slots[0]!.id === slot.id;
    });
    const winner = closest(rivals, slot);
    assign(winner, slot);
    open = open.filter((d) => d !== winner);
  }

  const ambiguous = open.filter((d) => slotsOf(d).length > 1);
  for (const group of groupBySharedSlots(ambiguous, slotsOf)) {
    const slots = group.slots.sort((a, b) => a.sip.day - b.sip.day || a.sip.name.localeCompare(b.sip.name));
    const shared = group.debits.length === slots.length ? shareOut(group.debits, slots, slotsOf) : null;
    if (shared) {
      for (const slot of slots) assign(shared.get(slot.id)!, slot);
    } else {
      for (const d of group.debits) {
        result.set(d.id, { kind: "several", holdingIds: slotsOf(d).map((s) => s.sip.holdingId) });
      }
    }
  }

  // Another amount from a SIP's payee, when that SIP has had no debit on this date.
  const changed = new Map<string, { slot: Slot; debits: SipDebit[] }>();
  for (const d of open) {
    if (result.has(d.id) || d.payeeKey === null) continue;
    const slots = freeSlots(d, (s) => s.payeeKey === d.payeeKey);
    if (slots.length !== 1) continue;
    const slot = slots[0]!;
    changed.set(slot.id, { slot, debits: [...(changed.get(slot.id)?.debits ?? []), d] });
  }
  for (const { slot, debits: rivals } of changed.values()) {
    result.set(closest(rivals, slot).id, { kind: "amount_changed", holdingId: slot.sip.holdingId });
  }

  return result;
}

import { randomUUID } from 'node:crypto';
import { HttpError, sha256Hex, stableJson, stableUuid, requireUuid } from './domain.mjs';
import { nativeAudioUsageConsistent } from './audio-perception-usage.mjs';
import { audioPerceptionPilot } from './audio-perception-settings.mjs';
const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'perception_budget_reserved', message); };
/** One durable authorization slot, NOT a provider-wide billing system. Unknown
 * outcomes consume the reservation forever; settlement never opens a retry slot. */
export function createAudioPerceptionBudget({ store, policy = audioPerceptionPilot }) {
  if (!store || !Number.isSafeInteger(policy.ceilingNanoUsd) || !Number.isSafeInteger(policy.priorSettledNanoUsd) || !Number.isSafeInteger(policy.reservationNanoUsd) || policy.priorSettledNanoUsd < 0 || policy.reservationNanoUsd < 1 || policy.priorSettledNanoUsd + policy.reservationNanoUsd > Math.min(5000000000, policy.ceilingNanoUsd)) throw new TypeError('Invalid bounded pilot budget.');
  const scope = { runId: stableUuid(`audio-perception-budget:${policy.authorizationId}`), attemptId: stableUuid(`audio-perception-budget-slot:${policy.authorizationId}:1`) };
  const checked = payload => { if (payload && (payload.policyHash !== hash(policy) || payload.reservationNanoUsd !== policy.reservationNanoUsd || payload.priorSettledNanoUsd !== policy.priorSettledNanoUsd)) throw new Error('Saved listener budget policy differs; fail closed.'); return payload; };
  async function read() {
    const reservation = checked((await store.readEvent({ ...scope, eventType: 'started' }))?.payload ?? null);
    const settlement = (await store.readEvent({ ...scope, eventType: 'completed' }))?.payload ?? null;
    if (settlement && (!reservation || settlement.reservationHash !== hash(reservation))) throw new Error('Saved listener settlement binding differs.');
    return { reservation, settlement, available: !reservation, chargedOrReservedNanoUsd: policy.priorSettledNanoUsd + (settlement?.conservativeNanoUsd ?? (reservation ? policy.reservationNanoUsd : 0)), dispatchSlotReusable: false };
  }
  async function reserve({ songId, attemptId, requestHash }) {
    requireUuid(songId, 'songId'); requireUuid(attemptId, 'attemptId');
    if (!/^[a-f0-9]{64}$/.test(requestHash ?? '')) throw new TypeError('Budget requires the exact request hash.');
    if ((await read()).reservation) fail('This pilot has already reserved its single paid request. Read retained evidence; do not dispatch again.');
    const reservation = { schemaVersion: 1, policyId: policy.id, policyHash: hash(policy), songId, attemptId, requestHash, claimNonce: randomUUID(), reservationNanoUsd: policy.reservationNanoUsd, priorSettledNanoUsd: policy.priorSettledNanoUsd, ceilingNanoUsd: policy.ceilingNanoUsd, priorReceiptHash: policy.priorReceiptHash, priorUsageHash: policy.priorUsageHash, createdAt: new Date().toISOString() };
    // Lost acknowledgement is intentionally uncertain even if readback matches:
    // recovering it must never grant another caller a dispatch permit.
    try { await store.append({ ...scope, eventType: 'started', payload: reservation }); }
    catch { await read(); fail('Reservation outcome is retained or uncertain. Paid replay is not permitted.'); }
    const saved = (await read()).reservation;
    if (stableJson(saved) !== stableJson(reservation)) fail('Another request owns this pilot reservation.');
    return Object.freeze({ ...reservation, reservationHash: hash(reservation), evidenceScope: scope });
  }
  async function settle({ reservation, rawResponseText, status }) {
    const saved = (await read()).reservation;
    if (!saved || hash(saved) !== reservation.reservationHash || saved.attemptId !== reservation.attemptId) throw new Error('Settlement does not own the listener reservation.');
    const responseHash = sha256Hex(Buffer.from(rawResponseText));
    let usage = null, envelope = null; try { envelope = JSON.parse(rawResponseText); usage = envelope?.usage ?? null; } catch { /* Keep full reservation. */ }
    let conservativeNanoUsd = policy.reservationNanoUsd, accounting = 'reservation_held_usage_unknown';
    if (nativeAudioUsageConsistent(usage, policy) && !envelope.choices?.some(choice=>choice.message?.audio != null)) {
      // Every input token is costed at the higher audio rate ($32/M); text
      // output at $10/M, both plus20% headroom. No cached-token discounts.
      conservativeNanoUsd = Math.ceil((usage.prompt_tokens * 32000 + usage.completion_tokens * 10000) * 1.2);
      accounting = 'conservative_usage_including_20_percent_headroom';
    }
    if (conservativeNanoUsd > policy.reservationNanoUsd) throw new Error('Provider usage exceeds reserved bound; reservation remains held.');
    const settlement = { schemaVersion: 1, reservationHash: hash(saved), responseHash, status, usage, usageHash: hash(usage), conservativeNanoUsd, accounting, currency: 'USD', rateCard: { inputNanoUsdPerToken: 32000, outputNanoUsdPerToken: 10000, headroomPercent: 20 }, actualInvoiceChargeKnown: false, dispatchSlotReusable: false };
    await store.append({ ...scope, eventType: 'completed', payload: settlement });
    return settlement;
  }
  return Object.freeze({ reserve, settle, read });
}

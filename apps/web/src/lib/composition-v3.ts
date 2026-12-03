export interface RationalBeat {
  n: number;
  d: number;
}

export interface CompositionV3Part {
  id: string;
  name: string;
  role: string;
  kind: 'pitched' | 'percussion' | 'vocal';
  required: boolean;
}

export interface CompositionV3Occurrence {
  id: string;
  name: string;
  startBeat: RationalBeat;
  durationBeats: RationalBeat;
  requiredPartIds: string[];
  harmonicIntent: string;
  recurringIdeaIds: string[];
  transitionIntent: string;
  [key: string]: unknown;
}

export interface CompositionV3Voice {
  id: string;
  occurrenceId: string;
  partId: string;
  name: string;
  kind: 'pitched' | 'percussion' | 'vocal';
}

export type CompositionV3Event = {
  id: string;
  occurrenceId: string;
  partId: string;
  voiceId: string;
  startBeat: RationalBeat;
  durationBeats: RationalBeat;
  kind: 'note' | 'chord' | 'percussion' | 'rest';
  midi?: number;
  pitchesMidi?: number[];
  hitName?: string;
  hitMidi?: number;
  velocity?: number;
  motifId?: string;
  tieGroupId?: string;
  tuplet?: { groupId: string; actual: number; normal: number; index: number; unitBeats: RationalBeat };
};

export interface CompositionV3Lyric {
  referenceId: string;
  sha256: string;
  text: string;
  origin: 'supplied' | 'requested_draft';
  placements: Array<{
    occurrenceId: string;
    partId: string;
    startBeat: RationalBeat;
    endBeat: RationalBeat;
    textStart: number;
    textEnd: number;
  }>;
}

export interface CompositionV3Harmony {
  id: string;
  occurrenceId: string;
  startBeat: RationalBeat;
  durationBeats: RationalBeat;
  symbol: string;
  role: string;
  bassMidi?: number;
  voicingMidi?: number[];
}

export interface CompositionV3MotifPlacement {
  motifId: string;
  occurrenceId: string;
  startBeat: RationalBeat;
  durationBeats: RationalBeat;
  relation: 'introduce' | 'repeat' | 'return' | 'variation' | 'development';
  eventIds: string[];
}

export interface CompositionV3GrooveEntry {
  occurrenceId: string;
  atBeat: RationalBeat;
  subdivisionBeats: RationalBeat;
  longShortRatio: RationalBeat;
}

export interface CompositionV3 {
  schemaVersion: 3;
  reviewState: 'draft' | 'review_required';
  sourcePlanRevisionId: string;
  sourceIntegrity: { planRevisionId: string; canonicalDocumentSha256: string };
  title: string;
  durationBeats: RationalBeat;
  durationSeconds: RationalBeat;
  parts: CompositionV3Part[];
  occurrences: CompositionV3Occurrence[];
  voices: CompositionV3Voice[];
  events: CompositionV3Event[];
  harmony: CompositionV3Harmony[];
  motifPlacements: CompositionV3MotifPlacement[];
  transitions: Array<{ fromOccurrenceId: string; toOccurrenceId: string; intent: string; eventIds: string[] }>;
  lyrics: CompositionV3Lyric[];
  ending: { occurrenceId: string; intent: string; eventIds: string[] };
  tempoMap: Array<{ atBeat: RationalBeat; bpm: number }>;
  meterMap: Array<{ atBeat: RationalBeat; numerator: number; denominator: number }>;
  grooveMap: CompositionV3GrooveEntry[];
  provenance: { runId: string; referenceSetSha256?: string } & (
    { approvedPlanDocument: Record<string, unknown>; planReviewId?: string;
      snapshotOrigin?: never; sourcePlanDocument?: never; draftAuthority?: never; planningReceipt?: never; sourceDerivation?: never; extensionProof?: never }
    | { snapshotOrigin: 'staged_plan_from_owner_request' | 'derived_plan_from_owner_command'; sourcePlanDocument: Record<string, unknown>;
      draftAuthority: Record<string, unknown>; planningReceipt: Record<string, unknown>;
      sourceDerivation?: { kind: 'validated_rational_structure'; baseRevisionId: string; sourceCompositionSha256: string; sourcePlanSha256: string; command: Record<string, unknown>; commandSha256: string; resultPlanSha256: string; sourceAuthoritySha256: string; priorDerivationSha256: string | null; sha256: string };
      extensionProof?: Record<string, unknown>;
      approvedPlanDocument?: never; planReviewId?: never }
  );
}

/** Display/edit source only. This does not attest authority or create a review. */
export function compositionSourcePlanV3(composition: CompositionV3): Record<string, unknown> | null {
  const provenance = composition.provenance;
  if (!provenance) return null;
  if (provenance.draftAuthority !== undefined || provenance.sourcePlanDocument !== undefined || provenance.snapshotOrigin !== undefined) {
    if (!['staged_plan_from_owner_request', 'derived_plan_from_owner_command'].includes(provenance.snapshotOrigin ?? '') || provenance.approvedPlanDocument !== undefined
        || provenance.planReviewId !== undefined || !provenance.draftAuthority || !provenance.planningReceipt) return null;
    if (provenance.snapshotOrigin === 'derived_plan_from_owner_command' && provenance.sourceDerivation?.kind !== 'validated_rational_structure') return null;
    if (provenance.snapshotOrigin === 'staged_plan_from_owner_request' && provenance.sourceDerivation !== undefined) return null;
    return provenance.sourcePlanDocument && typeof provenance.sourcePlanDocument === 'object' && !Array.isArray(provenance.sourcePlanDocument)
      ? provenance.sourcePlanDocument : null;
  }
  return provenance.approvedPlanDocument && typeof provenance.approvedPlanDocument === 'object' && !Array.isArray(provenance.approvedPlanDocument)
    ? provenance.approvedPlanDocument : null;
}

export type CompositionV3Edit =
  | { type: 'update'; eventId: string; patch: Partial<Pick<CompositionV3Event, 'partId' | 'voiceId' | 'startBeat' | 'durationBeats' | 'kind' | 'midi' | 'pitchesMidi' | 'hitName' | 'hitMidi' | 'velocity' | 'motifId' | 'tieGroupId' | 'tuplet'>> }
  | { type: 'add'; event: CompositionV3Event }
  | { type: 'remove'; eventId: string }
  | { type: 'update_harmony'; harmonyId: string; patch: Partial<Pick<CompositionV3Harmony, 'symbol' | 'role' | 'bassMidi' | 'voicingMidi'>> }
  | { type: 'update_motif_placement'; motifId: string; occurrenceId: string; startBeat?: RationalBeat; patch: Partial<Pick<CompositionV3MotifPlacement, 'relation' | 'eventIds'>> }
  | { type: 'update_groove'; occurrenceId: string; atBeat: RationalBeat; patch: Partial<Pick<CompositionV3GrooveEntry, 'subdivisionBeats' | 'longShortRatio'>> }
  | { type: 'update_tie_group'; eventId: string; tieGroupId?: string }
  | { type: 'update_tuplet_group'; eventId: string; patch: Partial<Pick<NonNullable<CompositionV3Event['tuplet']>, 'groupId' | 'actual' | 'normal' | 'unitBeats'>> };

export type CompositionV3AuditionScope =
  | { kind: 'full' }
  | { kind: 'occurrence'; occurrenceId: string }
  | { kind: 'part'; partId: string; occurrenceId?: string };

export interface CompositionV3Audition {
  stop(): void;
  finished?: Promise<void>;
}

type Q = { n: bigint; d: bigint };
const asQ = (value: RationalBeat): Q => ({ n: BigInt(value.n), d: BigInt(value.d) });
const gcd = (left: bigint, right: bigint): bigint => {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
};
const normQ = (n: bigint, d: bigint): Q => {
  if (d < 0n) { n = -n; d = -d; }
  const factor = gcd(n, d);
  return { n: n / factor, d: d / factor };
};
const addQ = (a: Q, b: Q): Q => normQ(a.n * b.d + b.n * a.d, a.d * b.d);
const subQ = (a: Q, b: Q): Q => normQ(a.n * b.d - b.n * a.d, a.d * b.d);
const mulQ = (a: Q, b: Q): Q => normQ(a.n * b.n, a.d * b.d);
const divQ = (a: Q, b: Q): Q => normQ(a.n * b.d, a.d * b.n);
const cmpQ = (a: Q, b: Q): number => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const floorQ = (a: Q): bigint => a.n >= 0n ? a.n / a.d : -((-a.n + a.d - 1n) / a.d);
const fromQ = (value: Q): RationalBeat => {
  const reduced = normQ(value.n, value.d);
  const n = Number(reduced.n);
  const d = Number(reduced.d);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d)) throw new Error('Rational beat exceeds safe integer storage.');
  return { n, d };
};

export function parseRationalBeat(value: string, { positive = false, nonNegative = false } = {}): RationalBeat {
  const match = value.trim().match(/^(-?\d+)(?:\/(\d+))?$/);
  if (!match) throw new Error('Enter an exact rational beat such as 1, 3/2, or 1/3.');
  const n = Number(match[1]);
  const d = Number(match[2] ?? 1);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0 || (positive && n <= 0) || (nonNegative && n < 0)) {
    throw new Error('Rational beat is outside the supported exact range.');
  }
  return fromQ(normQ(BigInt(n), BigInt(d)));
}

export function formatRationalBeat(value: RationalBeat): string {
  const reduced = fromQ(asQ(value));
  return reduced.d === 1 ? String(reduced.n) : `${reduced.n}/${reduced.d}`;
}

export function addRationalBeatsV3(left: RationalBeat, right: RationalBeat): RationalBeat {
  return fromQ(addQ(asQ(left), asQ(right)));
}

export function rationalBeatsEqualV3(left: RationalBeat, right: RationalBeat): boolean {
  return cmpQ(asQ(left), asQ(right)) === 0;
}

export function scaleRationalBeatV3(value: RationalBeat, multiplier: RationalBeat): RationalBeat {
  return fromQ(mulQ(asQ(value), asQ(multiplier)));
}

export function stableJsonV3(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJsonV3).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJsonV3((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

export async function sha256HexV3(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(stableJsonV3(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function patchWithoutUndefined<T extends object>(target: T, patch: Partial<T>): T {
  const updated = { ...target, ...structuredClone(patch) };
  for (const [key, value] of Object.entries(patch)) if (value === undefined) delete (updated as Record<string, unknown>)[key];
  return updated;
}

function recalculateMotifPlacement(composition: CompositionV3, placement: CompositionV3MotifPlacement): void {
  const events = placement.eventIds.map(id => composition.events.find(event => event.id === id));
  if (events.some(event => !event || event.occurrenceId !== placement.occurrenceId)) throw new Error('Motif placement events must exist in the same occurrence.');
  if (!events.length) throw new Error('A motif placement needs at least one authored event.');
  const starts = events.map(event => asQ(event!.startBeat));
  const ends = events.map(event => addQ(asQ(event!.startBeat), asQ(event!.durationBeats)));
  const start = starts.reduce((current, value) => cmpQ(value, current) < 0 ? value : current);
  const end = ends.reduce((current, value) => cmpQ(value, current) > 0 ? value : current);
  placement.startBeat = fromQ(start);
  placement.durationBeats = fromQ(subQ(end, start));
}

function removeEventFromMotifPlacements(composition: CompositionV3, eventId: string): void {
  for (const placement of [...composition.motifPlacements]) {
    if (!placement.eventIds.includes(eventId)) continue;
    placement.eventIds = placement.eventIds.filter(id => id !== eventId);
    if (!placement.eventIds.length) {
      composition.motifPlacements = composition.motifPlacements.filter(item => item !== placement);
    } else recalculateMotifPlacement(composition, placement);
  }
}

function sourceMotifIds(composition: CompositionV3): Set<string> {
  const document = compositionSourcePlanV3(composition) as { musicalPlan?: { motifs?: Array<{ id?: unknown }> } } | null;
  return new Set((document?.musicalPlan?.motifs ?? []).flatMap(motif => typeof motif.id === 'string' ? [motif.id] : []));
}

function syncEventMotif(composition: CompositionV3, eventId: string, nextMotifId: string | undefined): void {
  const event = composition.events.find(item => item.id === eventId);
  if (!event) throw new Error(`Composition event ${eventId} no longer exists.`);
  if (event.motifId === nextMotifId) return;
  if (nextMotifId && !sourceMotifIds(composition).has(nextMotifId)) throw new Error('Motif identity must be declared in the retained source Plan.');

  removeEventFromMotifPlacements(composition, eventId);
  delete event.motifId;
  if (!nextMotifId) return;

  for (const placement of [...composition.motifPlacements]) {
    if (placement.occurrenceId !== event.occurrenceId || !placement.eventIds.includes(eventId)) continue;
    placement.eventIds = placement.eventIds.filter(id => id !== eventId);
    if (!placement.eventIds.length) composition.motifPlacements = composition.motifPlacements.filter(item => item !== placement);
    else recalculateMotifPlacement(composition, placement);
  }

  let placement = composition.motifPlacements.find(item => item.occurrenceId === event.occurrenceId
    && item.motifId === nextMotifId && rationalBeatsEqualV3(item.startBeat, event.startBeat));
  if (!placement) {
    const occurrenceIndex = composition.occurrences.findIndex(item => item.id === event.occurrenceId);
    const hasEarlierPlacement = composition.motifPlacements.some(item => {
      if (item.motifId !== nextMotifId) return false;
      const earlierOccurrenceIndex = composition.occurrences.findIndex(occurrence => occurrence.id === item.occurrenceId);
      return earlierOccurrenceIndex < occurrenceIndex
        || (earlierOccurrenceIndex === occurrenceIndex && cmpQ(asQ(item.startBeat), asQ(event.startBeat)) < 0);
    });
    placement = {
      motifId: nextMotifId,
      occurrenceId: event.occurrenceId,
      startBeat: structuredClone(event.startBeat),
      durationBeats: structuredClone(event.durationBeats),
      relation: hasEarlierPlacement ? 'return' : 'introduce',
      eventIds: []
    };
    composition.motifPlacements.push(placement);
  }
  placement.eventIds = [...new Set([...placement.eventIds, eventId])];
  event.motifId = nextMotifId;
  recalculateMotifPlacement(composition, placement);
}

function updateMotifPlacementMembers(composition: CompositionV3, placement: CompositionV3MotifPlacement, eventIds: string[]): void {
  if (!Array.isArray(eventIds) || !eventIds.length || new Set(eventIds).size !== eventIds.length) {
    throw new Error('A motif placement needs unique authored event IDs.');
  }
  const members = eventIds.map(id => composition.events.find(event => event.id === id));
  if (members.some(event => !event || event.occurrenceId !== placement.occurrenceId)) {
    throw new Error('Motif event IDs must resolve to events in this occurrence.');
  }
  const memberSet = new Set(eventIds);
  for (const other of [...composition.motifPlacements]) {
    if (other === placement || other.occurrenceId !== placement.occurrenceId) continue;
    other.eventIds = other.eventIds.filter(id => !memberSet.has(id));
    if (!other.eventIds.length) composition.motifPlacements = composition.motifPlacements.filter(item => item !== other);
    else recalculateMotifPlacement(composition, other);
  }
  placement.eventIds = [...eventIds];
  for (const event of composition.events.filter(item => item.occurrenceId === placement.occurrenceId)) {
    const hasPlacementMembership = composition.motifPlacements.some(item => item.occurrenceId === event.occurrenceId
      && item.motifId === event.motifId && item.eventIds.includes(event.id));
    if (event.motifId === placement.motifId && !memberSet.has(event.id) && !hasPlacementMembership) delete event.motifId;
  }
  for (const event of members as CompositionV3Event[]) event.motifId = placement.motifId;
  recalculateMotifPlacement(composition, placement);
}

export function applyCompositionV3Edits(composition: CompositionV3, edits: CompositionV3Edit[]): CompositionV3 {
  const next = structuredClone(composition);
  for (const edit of edits) {
    if (edit.type === 'update') {
      const index = next.events.findIndex(event => event.id === edit.eventId);
      if (index < 0) throw new Error(`Composition event ${edit.eventId} no longer exists.`);
      const patch = structuredClone(edit.patch);
      const changesMotif = Object.hasOwn(patch, 'motifId');
      const motifId = patch.motifId;
      if (changesMotif) delete patch.motifId;
      next.events[index] = patchWithoutUndefined<CompositionV3Event>(next.events[index], patch);
      if (changesMotif) syncEventMotif(next, edit.eventId, motifId);
    } else if (edit.type === 'add') {
      if (next.events.some(event => event.id === edit.event.id)) throw new Error(`Composition event ${edit.event.id} already exists.`);
      const event = structuredClone(edit.event);
      const motifId = event.motifId;
      delete event.motifId;
      next.events.push(event);
      if (motifId) syncEventMotif(next, event.id, motifId);
    } else if (edit.type === 'remove') {
      const index = next.events.findIndex(event => event.id === edit.eventId);
      if (index < 0) throw new Error(`Composition event ${edit.eventId} no longer exists.`);
      removeEventFromMotifPlacements(next, edit.eventId);
      next.events.splice(index, 1);
    } else if (edit.type === 'update_harmony') {
      const index = next.harmony.findIndex(item => item.id === edit.harmonyId);
      if (index < 0) throw new Error(`Harmony event ${edit.harmonyId} no longer exists.`);
      next.harmony[index] = patchWithoutUndefined<CompositionV3Harmony>(next.harmony[index], edit.patch);
    } else if (edit.type === 'update_motif_placement') {
      const matches = next.motifPlacements.filter(item => item.motifId === edit.motifId && item.occurrenceId === edit.occurrenceId);
      let placement: CompositionV3MotifPlacement | undefined;
      if (edit.startBeat === undefined) placement = matches.length === 1 ? matches[0] : undefined;
      else {
        const startBeat = edit.startBeat;
        placement = matches.find(item => rationalBeatsEqualV3(item.startBeat, startBeat));
      }
      if (!placement) {
        if (edit.startBeat === undefined && matches.length > 1) {
          throw new Error(`Motif placement ${edit.motifId} is ambiguous in ${edit.occurrenceId}; include its exact startBeat.`);
        }
        throw new Error(`Motif placement ${edit.motifId} no longer exists at the requested beat in ${edit.occurrenceId}.`);
      }
      const { eventIds, ...otherPatch } = edit.patch;
      Object.assign(placement, patchWithoutUndefined(placement, otherPatch));
      if (eventIds) updateMotifPlacementMembers(next, placement, eventIds);
    } else if (edit.type === 'update_groove') {
      const entry = next.grooveMap.find(item => item.occurrenceId === edit.occurrenceId && cmpQ(asQ(item.atBeat), asQ(edit.atBeat)) === 0);
      if (!entry) throw new Error(`Groove event at ${formatRationalBeat(edit.atBeat)} no longer exists.`);
      Object.assign(entry, patchWithoutUndefined(entry, edit.patch));
    } else if (edit.type === 'update_tie_group') {
      const event = next.events.find(item => item.id === edit.eventId);
      if (!event) throw new Error(`Composition event ${edit.eventId} no longer exists.`);
      if (!['note', 'chord'].includes(event.kind)) throw new Error('Only notes and chords can belong to a tie group.');
      const members = event.tieGroupId
        ? next.events.filter(item => item.occurrenceId === event.occurrenceId && item.tieGroupId === event.tieGroupId)
        : [event];
      for (const member of members) {
        if (edit.tieGroupId === undefined) delete member.tieGroupId;
        else member.tieGroupId = edit.tieGroupId;
      }
    } else {
      const event = next.events.find(item => item.id === edit.eventId);
      if (!event?.tuplet) throw new Error(`Tuplet group for event ${edit.eventId} no longer exists.`);
      const oldGroupId = event.tuplet.groupId;
      for (const member of next.events.filter(item => item.occurrenceId === event.occurrenceId && item.tuplet?.groupId === oldGroupId)) {
        member.tuplet = { ...member.tuplet!, ...structuredClone(edit.patch), index: member.tuplet!.index };
      }
    }
  }
  next.events.sort((left, right) => cmpQ(asQ(left.startBeat), asQ(right.startBeat)) || left.partId.localeCompare(right.partId) || left.voiceId.localeCompare(right.voiceId) || left.id.localeCompare(right.id));
  return next;
}

function swungBeat(beat: Q, grooves: CompositionV3['grooveMap']): Q {
  let selected: CompositionV3['grooveMap'][number] | null = null;
  for (const groove of grooves) {
    if (cmpQ(asQ(groove.atBeat), beat) <= 0) selected = groove;
    else break;
  }
  if (!selected) return beat;
  const at = asQ(selected.atBeat);
  const subdivision = asQ(selected.subdivisionBeats);
  const ratio = asQ(selected.longShortRatio);
  const pair = mulQ(subdivision, { n: 2n, d: 1n });
  const elapsed = subQ(beat, at);
  const pairIndex = floorQ(divQ(elapsed, pair));
  const pairStart = mulQ(pair, { n: pairIndex, d: 1n });
  const within = subQ(elapsed, pairStart);
  const long = mulQ(pair, normQ(ratio.n, ratio.n + ratio.d));
  const short = mulQ(pair, normQ(ratio.d, ratio.n + ratio.d));
  const warped = cmpQ(within, subdivision) <= 0
    ? mulQ(within, divQ(long, subdivision))
    : addQ(long, mulQ(subQ(within, subdivision), divQ(short, subdivision)));
  return addQ(at, addQ(pairStart, warped));
}

function secondsAtBeat(beat: Q, tempoMap: CompositionV3['tempoMap']): number {
  let elapsed = 0;
  const target = Number(beat.n) / Number(beat.d);
  for (let index = 0; index < tempoMap.length; index += 1) {
    const start = Number(tempoMap[index].atBeat.n) / tempoMap[index].atBeat.d;
    const end = index + 1 < tempoMap.length
      ? Number(tempoMap[index + 1].atBeat.n) / tempoMap[index + 1].atBeat.d
      : target;
    if (target <= start) break;
    const segmentEnd = Math.min(target, end);
    elapsed += Math.max(0, segmentEnd - start) * 60 / tempoMap[index].bpm;
    if (target <= end) break;
  }
  return elapsed;
}

function midiFrequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function percussionFamily(event: CompositionV3Event): 'kick' | 'snare' | 'hat' | 'tom' | 'other' {
  const label = `${event.hitName ?? ''} ${event.hitMidi ?? ''}`.toLowerCase();
  if (/kick|bass drum|\b35\b|\b36\b/.test(label)) return 'kick';
  if (/snare|\b38\b|\b40\b/.test(label)) return 'snare';
  if (/hat|cymbal|\b42\b|\b44\b|\b46\b|\b49\b|\b51\b/.test(label)) return 'hat';
  if (/tom|\b41\b|\b43\b|\b45\b|\b47\b|\b48\b|\b50\b/.test(label)) return 'tom';
  return 'other';
}

function schedulePitched(context: AudioContext, destination: AudioNode, midi: number, when: number, length: number, kind: 'pitched' | 'vocal', velocityScale = 1): OscillatorNode {
  const oscillator = context.createOscillator();
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  oscillator.type = kind === 'vocal' ? 'sine' : 'triangle';
  oscillator.frequency.setValueAtTime(midiFrequency(midi), when);
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(kind === 'vocal' ? 2400 : 3200, when);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.linearRampToValueAtTime(0.16 * velocityScale, when + 0.012);
  gain.gain.setValueAtTime(0.12 * velocityScale, Math.max(when + 0.02, when + length - 0.045));
  gain.gain.exponentialRampToValueAtTime(0.0001, when + length + 0.045);
  oscillator.connect(filter).connect(gain).connect(destination);
  oscillator.start(when);
  oscillator.stop(when + length + 0.05);
  return oscillator;
}

function scheduleNoise(context: AudioContext, destination: AudioNode, when: number, length: number, family: string, velocityScale = 1): AudioBufferSourceNode {
  const duration = Math.max(0.04, Math.min(0.35, length));
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let index = 0; index < data.length; index += 1) data[index] = Math.random() * 2 - 1;
  const source = context.createBufferSource();
  source.buffer = buffer;
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  filter.type = family === 'hat' ? 'highpass' : 'bandpass';
  filter.frequency.setValueAtTime(family === 'hat' ? 6500 : family === 'tom' ? 500 : 1800, when);
  gain.gain.setValueAtTime((family === 'hat' ? 0.07 : 0.13) * velocityScale, when);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
  source.connect(filter).connect(gain).connect(destination);
  source.start(when);
  source.stop(when + duration + 0.01);
  return source;
}

/** Start a local symbolic WebAudio audition from the saved v3 events. */
export async function startCompositionV3Audition(composition: CompositionV3, scope: CompositionV3AuditionScope = { kind: 'full' }, isCurrent: () => boolean = () => true): Promise<CompositionV3Audition> {
  const AudioContextClass = globalThis.AudioContext;
  if (!AudioContextClass) throw new Error('This browser does not expose Web Audio.');
  const occurrenceId = scope.kind === 'occurrence' ? scope.occurrenceId : scope.kind === 'part' ? scope.occurrenceId : undefined;
  const selectedOccurrence = occurrenceId ? composition.occurrences.find(item => item.id === occurrenceId) : null;
  if (occurrenceId && !selectedOccurrence) throw new Error('The selected occurrence is no longer in this composition.');
  if (scope.kind === 'part' && !composition.parts.some(part => part.id === scope.partId)) throw new Error('The selected part is no longer in this composition.');
  if(!isCurrent())throw new DOMException('Audition cancelled.', 'AbortError');
  const context = new AudioContextClass();
  try {
    await context.resume();
    if(!isCurrent())throw new DOMException('Audition cancelled.', 'AbortError');
    if(context.state!=='running')throw new Error('Browser audio is suspended. Start audition again when ready.');
  } catch(cause) {
    if(context.state!=='closed')await context.close().catch(()=>{});
    throw cause;
  }
  const partById = new Map(composition.parts.map(part => [part.id, part]));
  const matchesScope = (event: CompositionV3Event) => scope.kind === 'full'
    || (scope.kind === 'occurrence' && event.occurrenceId === scope.occurrenceId)
    || (scope.kind === 'part' && event.partId === scope.partId && (!scope.occurrenceId || event.occurrenceId === scope.occurrenceId));
  const audible = composition.events.filter(event => matchesScope(event) && event.kind !== 'rest');
  const grooveMap = [...composition.grooveMap].sort((left, right) => cmpQ(asQ(left.atBeat), asQ(right.atBeat)));
  const playbackTempoMap = composition.tempoMap.map(item => ({ ...item, atBeat: fromQ(swungBeat(asQ(item.atBeat), grooveMap)) }));
  const selectionStart = selectedOccurrence ? asQ(selectedOccurrence.startBeat) : { n: 0n, d: 1n };
  const selectionEnd = selectedOccurrence
    ? addQ(asQ(selectedOccurrence.startBeat), asQ(selectedOccurrence.durationBeats))
    : asQ(composition.durationBeats);
  const selectionStartSeconds = secondsAtBeat(swungBeat(selectionStart, grooveMap), playbackTempoMap);
  const tieGroups = new Map<string, CompositionV3Event[]>();
  const scheduled: Array<{ event: CompositionV3Event; eventIds: string[]; start: Q; end: Q }> = [];
  for (const event of audible) {
    if (!event.tieGroupId) {
      const start = swungBeat(asQ(event.startBeat), grooveMap);
      const end = swungBeat(addQ(asQ(event.startBeat), asQ(event.durationBeats)), grooveMap);
      scheduled.push({ event, eventIds: [event.id], start, end });
    } else {
      const group = tieGroups.get(event.tieGroupId) ?? [];
      group.push(event);
      tieGroups.set(event.tieGroupId, group);
    }
  }
  for (const group of tieGroups.values()) {
    group.sort((left, right) => cmpQ(asQ(left.startBeat), asQ(right.startBeat)));
    const first = group[0];
    const last = group.at(-1)!;
    scheduled.push({
      event: first,
      eventIds: group.map(event => event.id),
      start: swungBeat(asQ(first.startBeat), grooveMap),
      end: swungBeat(addQ(asQ(last.startBeat), asQ(last.durationBeats)), grooveMap)
    });
  }
  const sources: Array<AudioScheduledSourceNode> = [];
  const startAt = context.currentTime + 0.08;
  for (const item of scheduled) {
    const part = partById.get(item.event.partId);
    if (!part) continue;
    const when = startAt + secondsAtBeat(item.start, playbackTempoMap) - selectionStartSeconds;
    const endAt = startAt + secondsAtBeat(item.end, playbackTempoMap) - selectionStartSeconds;
    const length = Math.max(0.035, endAt - when);
    const defaultVelocity = item.event.kind === 'chord' ? 82 : 96;
    const velocityScale = item.event.velocity == null ? 1 : item.event.velocity / defaultVelocity;
    if (item.event.kind === 'percussion') {
      const family = percussionFamily(item.event);
      if (family === 'kick') {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(120, when);
        oscillator.frequency.exponentialRampToValueAtTime(42, when + 0.12);
        gain.gain.setValueAtTime(0.35 * velocityScale, when);
        gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.18);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(when);
        oscillator.stop(when + 0.19);
        sources.push(oscillator);
      } else {
        sources.push(scheduleNoise(context, context.destination, when, length, family, velocityScale));
      }
      continue;
    }
    const pitches = item.event.kind === 'note' ? [item.event.midi!]
      : item.event.kind === 'chord' ? item.event.pitchesMidi ?? [] : [];
    for (const midi of pitches) sources.push(schedulePitched(context, context.destination, midi, when, length, part.kind === 'vocal' ? 'vocal' : 'pitched', velocityScale));
  }
  let stopped = false;
  let finishTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveFinished!: () => void;
  const finished = new Promise<void>(resolve => { resolveFinished = resolve; });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (finishTimer) clearTimeout(finishTimer);
    for (const source of sources) {
      try { source.stop(); } catch { /* already ended */ }
    }
    void context.close();
    resolveFinished();
  };
  const totalSeconds = secondsAtBeat(swungBeat(selectionEnd, grooveMap), playbackTempoMap) - selectionStartSeconds;
  finishTimer = setTimeout(stop, Math.ceil((totalSeconds + 0.25) * 1000));
  return {
    stop,
    finished
  };
}

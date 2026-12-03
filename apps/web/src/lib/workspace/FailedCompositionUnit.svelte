<script lang="ts">
  import {addFailedUnitMotif,removeFailedUnitMotif,motifRelations} from './failed-unit-motifs';
  import { addRationalBeatsV3, formatRationalBeat, parseRationalBeat, type RationalBeat } from '$lib/composition-v3';

  type EventKind = 'note' | 'chord' | 'percussion' | 'rest';

  type AvailablePart = {
    id: string;
    name: string;
    kind: 'pitched' | 'percussion' | 'vocal';
  };

  type UnitVoice = {
    id: string;
    partId: string;
    name: string;
    kind: 'pitched' | 'percussion' | 'vocal';
    [key: string]: unknown;
  };

  type UnitEvent = {
    id: string;
    partId: string;
    voiceId: string;
    startBeat: RationalBeat;
    durationBeats: RationalBeat;
    kind: EventKind;
    occurrenceId?: string;
    midi?: number;
    pitchesMidi?: number[];
    hitName?: string;
    hitMidi?: number;
    velocity?: number;
    [key: string]: unknown;
  };

  type FailedUnit = {
    schemaVersion: number;
    occurrenceId: string;
    voices: UnitVoice[];
    events: UnitEvent[];
    [key: string]: unknown;
  };

  type FailedCandidate = {
    baselineUnit: FailedUnit;
    source: { occurrenceId: string; attemptId?: string };
    runStateSha256: string;
    candidateSha256: string;
  };

  type CorrectionProposal = {
    id: string;
    status: string;
    correctedUnit: FailedUnit;
    changes: unknown;
    reason: string;
    correctedUnitSha256?: string;
    proposalSha256?: string;
  };

  type ServerChange = {
    path: string;
    operation: string;
    before?: unknown;
    after?: unknown;
  };

  type EventReviewRow = {
    id: string;
    before: UnitEvent | undefined;
    after: UnitEvent | undefined;
    beforeVoice: string;
    afterVoice: string;
    changedFields: string[];
    otherChanges: string[];
  };

  type MetadataReviewItem = {
    key: string;
    label: string;
    count: number;
  };

  type EventInputs = {
    startBeat: string;
    durationBeats: string;
    midi: string;
    chord: string;
    hitName: string;
    hitMidi: string;
    intensity: string;
  };

  type NewEventInputs = EventInputs;

  export let candidate: FailedCandidate;
  export let proposal: CorrectionProposal | null = null;
  export let busy = false;
  export let availableParts: AvailablePart[] | undefined = undefined;
  export let availableMotifs:{id:string;description:string}[]=[];
  export let occurrenceDurationBeats: RationalBeat | undefined = undefined;
  export let onPropose: (request: { correctedUnit: FailedUnit; reason: string }) => Promise<void> = async () => {};
  export let onKeep: () => Promise<void> = async () => {};
  export let onDismiss: () => Promise<void> = async () => {};

  let originalUnit = structuredClone(candidate.baselineUnit);
  let draftUnit = structuredClone(candidate.baselineUnit);
  let selectedVoiceId = candidate.baselineUnit.voices[0]?.id ?? '';
  let inputDrafts = makeInputs(candidate.baselineUnit);
  let reason = '';
  let localBusy = false;
  let motifId='',motifRelation='variation',motifStart='0',motifDuration='',motifEvents:string[]=[];
  let error = '';
  let status = '';
  let selectedNewVoicePartId = '';
  let newVoiceName = '';
  let newEventKind: EventKind = 'note';
  let eventKindOptions: EventKind[] = ['note', 'chord', 'percussion', 'rest'];
  let newEventInputs: NewEventInputs = {
    startBeat: '0', durationBeats: '1/2', midi: '60', chord: '60, 67', hitName: 'Crash Cymbal 1', hitMidi: '49', intensity: ''
  };
  let syncedCandidateKey = candidateKey(candidate);

  const REVIEWED_EVENT_FIELDS = [
    'voiceId', 'startBeat', 'durationBeats', 'kind', 'midi', 'pitchesMidi',
    'hitName', 'hitMidi', 'velocity', 'motifId', 'tieGroupId', 'tuplet'
  ];
  const DISPLAYED_EVENT_FIELDS = new Set([
    'voiceId', 'startBeat', 'durationBeats', 'kind', 'midi', 'pitchesMidi', 'hitName', 'hitMidi', 'velocity'
  ]);

  $: currentCandidateKey = candidateKey(candidate);
  $: if (currentCandidateKey !== syncedCandidateKey) {
    syncedCandidateKey = currentCandidateKey;
    originalUnit = structuredClone(candidate.baselineUnit);
    draftUnit = structuredClone(candidate.baselineUnit);
    selectedVoiceId = candidate.baselineUnit.voices[0]?.id ?? '';
    inputDrafts = makeInputs(candidate.baselineUnit);
    selectedNewVoicePartId = '';
    newVoiceName = '';
    newEventKind = 'note';
    newEventInputs = { startBeat: '0', durationBeats: '1/2', midi: '60', chord: '60, 67', hitName: 'Crash Cymbal 1', hitMidi: '49', intensity: '' };
    reason = '';
    motifId='';motifRelation='variation';motifStart='0';motifDuration='';motifEvents=[];
    error = '';
    status = '';
  }
  $: if (draftUnit.voices.length && !draftUnit.voices.some(voice => voice.id === selectedVoiceId)) {
    selectedVoiceId = draftUnit.voices[0].id;
  }
  $: selectedVoice = draftUnit.voices.find(voice => voice.id === selectedVoiceId) ?? null;
  $: partOptions = availableParts?.length ? availableParts : inferParts(originalUnit);
  $: if (partOptions.length && !partOptions.some(part => part.id === selectedNewVoicePartId)) {
    selectedNewVoicePartId = partOptions[0].id;
    newVoiceName = `${partOptions[0].name} 2`;
  }
  $: selectedNewVoicePart = partOptions.find(part => part.id === selectedNewVoicePartId) ?? null;
  $: eventKindOptions = selectedVoice ? kindsForPart(selectedVoice.kind) : ['note', 'chord', 'percussion', 'rest'];
  $: if (eventKindOptions.length && !eventKindOptions.includes(newEventKind)) newEventKind = eventKindOptions[0];
  $: effectiveOccurrenceDuration = occurrenceDurationBeats ?? inferredOccurrenceDuration(originalUnit);
  $: occurrenceDurationSource = occurrenceDurationBeats ? 'approved section length' : 'latest retained event end';
  $: visibleEvents = draftUnit.events
    .filter(event => event.voiceId === selectedVoiceId)
    .sort((left, right) => compareBeat(left.startBeat, right.startBeat) || left.id.localeCompare(right.id));
  $: changedCount = [...new Set([...originalUnit.events.map(event => event.id), ...draftUnit.events.map(event => event.id)])]
    .filter(eventId => isEventChanged(eventId)).length;
  $: motifPlacements=Array.isArray(draftUnit.motifs)?draftUnit.motifs:[];
  $: motifsChanged=comparable(originalUnit.motifs??[])!==comparable(draftUnit.motifs??[]);
  $: proposalEventRows = proposal ? reviewEventRows(proposal) : [];
  $: proposalMetadataItems = proposal ? metadataReview(proposal, proposalEventRows) : [];
  $: serverChangeCount = proposal ? serverChanges(proposal.changes).length : 0;

  function candidateKey(value: FailedCandidate): string {
    return `${value.runStateSha256}:${value.candidateSha256}:${value.source.attemptId}`;
  }

  function makeInputs(unit: FailedUnit): Record<string, EventInputs> {
    return Object.fromEntries(unit.events.map(event => [event.id, {
      startBeat: formatRationalBeat(event.startBeat),
      durationBeats: formatRationalBeat(event.durationBeats),
      midi: event.midi == null ? '' : String(event.midi),
      chord: (event.pitchesMidi ?? []).join(', '),
      hitName: event.hitName ?? '',
      hitMidi: event.hitMidi == null ? '' : String(event.hitMidi),
      intensity: event.velocity == null ? '' : String(event.velocity)
    }]));
  }

  function inputsFor(eventId: string): EventInputs {
    return inputDrafts[eventId] ?? { startBeat: '', durationBeats: '', midi: '', chord: '', hitName: '', hitMidi: '', intensity: '' };
  }

  function setInput(eventId: string, field: keyof EventInputs, value: string) {
    inputDrafts = { ...inputDrafts, [eventId]: { ...inputsFor(eventId), [field]: value } };
  }

  function inferParts(unit: FailedUnit): AvailablePart[] {
    const parts = new Map<string, AvailablePart>();
    for (const voice of unit.voices) {
      if (!parts.has(voice.partId)) parts.set(voice.partId, { id: voice.partId, name: voice.name, kind: voice.kind });
    }
    for (const event of unit.events) {
      if (event.partId && !parts.has(event.partId)) {
        parts.set(event.partId, {
          id: event.partId,
          name: event.partId.replace(/[_-]+/g, ' ').replace(/^./, letter => letter.toUpperCase()),
          kind: event.kind === 'percussion' ? 'percussion' : 'pitched'
        });
      }
    }
    return [...parts.values()];
  }

  function kindsForPart(kind: AvailablePart['kind']): EventKind[] {
    return kind === 'percussion' ? ['percussion', 'rest'] : ['note', 'chord', 'rest'];
  }

  function isRationalBeat(value: unknown): value is RationalBeat {
    return isRecord(value) && Number.isSafeInteger(value.n) && Number.isSafeInteger(value.d)
      && Number(value.n) >= 0 && Number(value.d) > 0;
  }

  function inferredOccurrenceDuration(unit: FailedUnit): RationalBeat | undefined {
    const declared = unit.occurrenceDurationBeats ?? unit.durationBeats;
    if (isRationalBeat(declared) && declared.n > 0) return structuredClone(declared);
    let latest: RationalBeat | undefined;
    for (const event of unit.events) {
      try {
        const end = addRationalBeatsV3(event.startBeat, event.durationBeats);
        if (!latest || compareBeat(end, latest) > 0) latest = end;
      } catch { /* Keep malformed failed material editable where the server permits it. */ }
    }
    return latest;
  }

  function subtractBeat(later: RationalBeat, earlier: RationalBeat): RationalBeat {
    const numerator = BigInt(later.n) * BigInt(earlier.d) - BigInt(earlier.n) * BigInt(later.d);
    const denominator = BigInt(later.d) * BigInt(earlier.d);
    if (numerator < 0n || denominator <= 0n) throw new Error('The event range is not a positive exact beat interval.');
    const divisor = gcd(numerator, denominator);
    const n = numerator / divisor;
    const d = denominator / divisor;
    if (n > BigInt(Number.MAX_SAFE_INTEGER) || d > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('The exact beat interval is outside the supported range.');
    }
    return { n: Number(n), d: Number(d) };
  }

  function uniqueNamespacedId(scope: 'voice' | 'event' | 'rest', label: string, existing: string[]): string {
    const occurrenceId = candidate.source.occurrenceId;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(occurrenceId)) {
      throw new Error('This section identifier cannot form a safe event ID.');
    }
    const prefix = `${occurrenceId}:${scope}:`;
    if (prefix.length >= 192) throw new Error('This section identifier is too long for another voice or event.');
    const stem = label.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || scope;
    const used = new Set(existing);
    for (let index = 1; index < 10000; index += 1) {
      const suffix = index === 1 ? '' : `-${index}`;
      const maximumStemLength = 192 - prefix.length - suffix.length;
      if (maximumStemLength < 1) throw new Error('This section identifier leaves no room for a unique ID.');
      const id = `${prefix}${stem.slice(0, maximumStemLength)}${suffix}`;
      if (!used.has(id)) return id;
    }
    throw new Error('A unique voice or event ID could not be created.');
  }

  function eventReferenceLabels(unit: FailedUnit, eventId: string): string[] {
    const labels = new Set<string>();
    const hasId = (value: unknown) => isRecord(value) && Array.isArray(value.eventIds) && value.eventIds.includes(eventId);
    if (Array.isArray(unit.motifs) && unit.motifs.some(hasId)) labels.add('a motif');
    const transition = unit.transition;
    if ((Array.isArray(transition) && transition.some(hasId)) || hasId(transition)) labels.add('a transition');
    if (hasId(unit.ending)) labels.add('the ending');
    return [...labels];
  }

  function chooseNewVoicePart(partId: string) {
    selectedNewVoicePartId = partId;
    const part = partOptions.find(item => item.id === partId);
    if (part) newVoiceName = `${part.name} 2`;
  }

  function addVoice() {
    if (busy || localBusy || !selectedNewVoicePart || !effectiveOccurrenceDuration || compareBeat(effectiveOccurrenceDuration, { n: 0, d: 1 }) <= 0) return;
    const name = newVoiceName.trim();
    if (!name || name.length > 160 || /[\u0000-\u001f\u007f]/.test(name)) {
      error = 'Enter a voice name of 1–160 characters without control characters.';
      return;
    }
    try {
      const voiceId = uniqueNamespacedId('voice', name, draftUnit.voices.map(voice => voice.id));
      const restId = uniqueNamespacedId('rest', `${name}-full-section`, draftUnit.events.map(event => event.id));
      const voice: UnitVoice = { id: voiceId, partId: selectedNewVoicePart.id, name, kind: selectedNewVoicePart.kind };
      const rest: UnitEvent = {
        id: restId,
        occurrenceId: candidate.source.occurrenceId,
        partId: selectedNewVoicePart.id,
        voiceId,
        startBeat: { n: 0, d: 1 },
        durationBeats: structuredClone(effectiveOccurrenceDuration),
        kind: 'rest'
      };
      draftUnit = { ...draftUnit, voices: [...draftUnit.voices, voice], events: [...draftUnit.events, rest] };
      selectedVoiceId = voiceId;
      inputDrafts = { ...inputDrafts, ...makeInputs({ ...draftUnit, events: [rest] }) };
      error = '';
      status = `Added ${name} with an intentional rest across the full ${occurrenceDurationSource}. Add events to replace only the rests they cover.`;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'The new voice could not be added.';
    }
  }

  function compareBeat(left: RationalBeat, right: RationalBeat): number {
    const a = BigInt(left.n) * BigInt(right.d);
    const b = BigInt(right.n) * BigInt(left.d);
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function gcd(left: bigint, right: bigint): bigint {
    let a = left < 0n ? -left : left;
    let b = right < 0n ? -right : right;
    while (b !== 0n) [a, b] = [b, a % b];
    return a || 1n;
  }

  function comparable(value: unknown): string {
    if (value == null) return 'null';
    if (Array.isArray(value)) return `[${value.map(comparable).join(',')}]`;
    if (isRecord(value)) {
      if ((typeof value.n === 'number' || typeof value.n === 'string')
        && (typeof value.d === 'number' || typeof value.d === 'string')) {
        try {
          let numerator = BigInt(value.n);
          let denominator = BigInt(value.d);
          if (denominator !== 0n) {
            if (denominator < 0n) { numerator = -numerator; denominator = -denominator; }
            const divisor = gcd(numerator, denominator);
            return `rational:${numerator / divisor}/${denominator / divisor}`;
          }
        } catch { /* Keep malformed provider data comparable as an ordinary object. */ }
      }
      return `{${Object.keys(value).filter(key => value[key] != null).sort().map(key => `${JSON.stringify(key)}:${comparable(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? String(value);
  }

  function voiceName(unit: FailedUnit, event: UnitEvent | undefined): string {
    if (!event) return 'Not present';
    return unit.voices.find(voice => voice.id === event.voiceId)?.name ?? event.voiceId;
  }

  function sameField(before: UnitEvent | undefined, after: UnitEvent | undefined, field: string): boolean {
    return comparable(before?.[field]) === comparable(after?.[field]);
  }

  function reviewEventRows(value: CorrectionProposal): EventReviewRow[] {
    const beforeById = new Map(originalUnit.events.map(event => [event.id, event]));
    const afterById = new Map(value.correctedUnit.events.map(event => [event.id, event]));
    const ids = [...new Set([...beforeById.keys(), ...afterById.keys()])];
    return ids.flatMap(id => {
      const before = beforeById.get(id);
      const after = afterById.get(id);
      const changedFields = REVIEWED_EVENT_FIELDS.filter(field => !sameField(before, after, field));
      if (!changedFields.length) return [];
      const otherChanges = changedFields
        .filter(field => !DISPLAYED_EVENT_FIELDS.has(field))
        .map(field => `${fieldLabel(field)}: ${eventFieldValue(before, field, originalUnit)} → ${eventFieldValue(after, field, value.correctedUnit)}`);
      return [{
        id,
        before,
        after,
        beforeVoice: voiceName(originalUnit, before),
        afterVoice: voiceName(value.correctedUnit, after),
        changedFields,
        otherChanges
      }];
    }).sort((left, right) => {
      const byVoice = left.afterVoice.localeCompare(right.afterVoice);
      if (byVoice) return byVoice;
      if (left.before && right.before) return compareBeat(left.before.startBeat, right.before.startBeat) || left.id.localeCompare(right.id);
      return left.id.localeCompare(right.id);
    });
  }

  function serverChanges(value: unknown): ServerChange[] {
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is ServerChange => isRecord(item) && typeof item.path === 'string' && typeof item.operation === 'string');
  }

  function pointerParts(path: string): string[] {
    return path.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  }

  function fieldLabel(field: string): string {
    const known: Record<string, string> = {
      occurrenceId: 'section identity', voiceId: 'voice', startBeat: 'start beat', durationBeats: 'duration',
      kind: 'event type', midi: 'pitch', pitchesMidi: 'chord pitches', hitName: 'percussion sound', hitMidi: 'percussion hit',
      velocity: 'intensity',
      motifId: 'motif link', tieGroupId: 'tie group', tuplet: 'tuplet marking', partId: 'musical part',
      lyricText: 'lyric text', lineId: 'lyric line', role: 'role', symbol: 'chord symbol', name: 'name', id: 'identity'
    };
    return known[field] ?? field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, letter => letter.toUpperCase());
  }

  function eventFieldValue(event: UnitEvent | undefined, field: string, unit: FailedUnit): string {
    if (!event) return 'not present';
    const value = event[field];
    if (field === 'startBeat' || field === 'durationBeats') {
      return isRecord(value) && typeof value.n === 'number' && typeof value.d === 'number'
        ? formatRationalBeat(value as unknown as RationalBeat)
        : 'not set';
    }
    if (field === 'voiceId') return voiceName(unit, event);
    if (field === 'kind') return eventTypeLabel(event);
    if (field === 'midi') return value == null ? 'not set' : `${pitchName(Number(value))} · MIDI ${value}`;
    if (field === 'pitchesMidi') return Array.isArray(value) ? value.map(pitch => pitchName(Number(pitch))).join(' + ') || 'not set' : 'not set';
    if (field === 'hitName') return typeof value === 'string' && value ? value : 'not set';
    if (field === 'hitMidi') return value == null ? 'not set' : `GM ${value}`;
    if (field === 'velocity') return event.kind === 'rest' ? 'Not applicable' : value == null ? `Default · MIDI ${defaultEventVelocity(event)}` : `MIDI ${value}`;
    if (field === 'tuplet') return value == null ? 'none' : pretty(value);
    return value == null ? 'none' : String(value);
  }

  function pitchName(midi: number): string {
    if (!Number.isInteger(midi) || midi < 0 || midi > 127) return `MIDI ${midi}`;
    const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    return `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;
  }

  function defaultEventVelocity(event: UnitEvent): number {
    return event.kind === 'chord' ? 82 : 96;
  }

  function eventSoundForReview(event: UnitEvent | undefined): string {
    if (!event) return 'Not present';
    if (event.kind === 'rest') return 'Rest';
    if (event.kind === 'note') return event.midi == null ? 'Unpitched note' : `${pitchName(event.midi)} · MIDI ${event.midi}`;
    if (event.kind === 'chord') return (event.pitchesMidi ?? []).map(pitch => pitchName(pitch)).join(' + ') || 'Chord without pitches';
    const name = event.hitName?.trim() || 'Percussion hit';
    return `${name}${event.hitMidi == null ? '' : ` · GM ${event.hitMidi}`}`;
  }

  function metadataReview(value: CorrectionProposal, musicalRows: EventReviewRow[]): MetadataReviewItem[] {
    const rows = serverChanges(value.changes);
    const changedById = new Map(musicalRows.map(row => [row.id, new Set(row.changedFields)]));
    const grouped = new Map<string, { label: string; count: number }>();
    const direct = new Map<string, MetadataReviewItem>();
    for (const change of rows) {
      const parts = pointerParts(change.path);
      if (parts[0] === 'events' && /^\d+$/.test(parts[1] ?? '') && parts.length >= 3) {
        const event = originalUnit.events[Number(parts[1])] ?? value.correctedUnit.events[Number(parts[1])];
        const field = parts[2];
        if (changedById.get(event?.id)?.has(field)) continue;
        const before = Object.hasOwn(change, 'before') ? change.before : undefined;
        const after = Object.hasOwn(change, 'after') ? change.after : undefined;
        const groupKey = `${field}:${change.operation}:${comparable(before)}:${comparable(after)}`;
        const defaultLabel = eventMetadataLabel(field, change, 1);
        const current = grouped.get(groupKey);
        if (current) current.count += 1;
        else grouped.set(groupKey, { label: defaultLabel, count: 1 });
        continue;
      }
      const label = describeNonEventChange(change, parts);
      const key = `${change.path}:${change.operation}:${comparable(change.before)}:${comparable(change.after)}`;
      const current = direct.get(key);
      if (current) direct.set(key, { ...current, count: current.count + 1 });
      else direct.set(key, { key, label, count: 1 });
    }
    const metadataItems = [...grouped.entries()].map(([key, item]) => ({
      key,
      label: item.label.replace(/\b1 event\b/, `${item.count} ${item.count === 1 ? 'event' : 'events'}`),
      count: item.count
    }));
    return [...metadataItems, ...direct.values()].filter(item => item.count > 0);
  }

  function shortValue(value: unknown): string {
    if (value == null) return 'empty';
    const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
    return text.length > 88 ? `${text.slice(0, 85)}…` : text;
  }

  function eventMetadataLabel(field: string, change: ServerChange, count: number): string {
    const before = Object.hasOwn(change, 'before') ? change.before : undefined;
    const after = Object.hasOwn(change, 'after') ? change.after : undefined;
    const countLabel = `${count} ${count === 1 ? 'event' : 'events'}`;
    if (field === 'occurrenceId' && change.operation === 'add') {
      return `Attached section identity ${JSON.stringify(String(after ?? ''))} to ${countLabel}`;
    }
    if (change.operation === 'remove' && before == null) {
      return `Cleared empty ${fieldLabel(field).toLowerCase()} from ${countLabel}`;
    }
    const action = change.operation === 'add' ? 'Added' : change.operation === 'remove' ? 'Removed' : 'Updated';
    return `${action} ${fieldLabel(field).toLowerCase()} (${shortValue(before)} → ${shortValue(after)}) on ${countLabel}`;
  }

  function describeNonEventChange(change: ServerChange, parts: string[]): string {
    const before = Object.hasOwn(change, 'before') ? shortValue(change.before) : 'not set';
    const after = Object.hasOwn(change, 'after') ? shortValue(change.after) : 'not set';
    const labels: Record<string, string> = {
      voices: 'Voices', harmony: 'Harmony', motifs: 'Motif plan', grooveMap: 'Groove map',
      transition: 'Section transition', ending: 'Section ending', patterns: 'Repeated pattern', lyricPlacements: 'Lyric placement'
    };
    const root = labels[parts[0]] ?? fieldLabel(parts[0] ?? 'composition detail');
    const detail = parts.slice(1).filter(part => !/^\d+$/.test(part)).map(fieldLabel).join(' · ');
    return `${root}${detail ? ` · ${detail}` : ''}: ${before} → ${after}`;
  }

  function updateEvent(eventId: string, patch: Record<string, unknown>) {
    const next = structuredClone(draftUnit);
    const index = next.events.findIndex(event => event.id === eventId);
    if (index < 0) return;
    const changed: Record<string, unknown> = { ...next.events[index] };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete changed[key];
      else changed[key] = value;
    }
    next.events[index] = changed as UnitEvent;
    draftUnit = next;
    error = '';
    status = '';
  }

  function commitBeat(eventId: string, field: 'startBeat' | 'durationBeats', rawValue?: string) {
    const raw = rawValue ?? inputsFor(eventId)[field];
    setInput(eventId, field, raw);
    try {
      const value = parseRationalBeat(raw, field === 'startBeat' ? { nonNegative: true } : { positive: true });
      updateEvent(eventId, { [field]: value });
      setInput(eventId, field, formatRationalBeat(value));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Enter a valid exact rational beat.';
    }
  }

  function commitMidi(eventId: string, rawValue?: string) {
    const raw = (rawValue ?? inputsFor(eventId).midi).trim();
    setInput(eventId, 'midi', raw);
    const midi = Number(raw);
    if (!raw || !Number.isInteger(midi) || midi < 0 || midi > 127) {
      error = 'MIDI pitch must be an integer from 0 to 127.';
      return;
    }
    updateEvent(eventId, { midi });
    setInput(eventId, 'midi', String(midi));
  }

  function commitChord(eventId: string, rawValue?: string) {
    const raw = (rawValue ?? inputsFor(eventId).chord).trim();
    setInput(eventId, 'chord', raw);
    const values = raw ? raw.split(',').map(value => Number(value.trim())) : [];
    if (values.length < 2 || values.length > 32 || values.some(value => !Number.isInteger(value) || value < 0 || value > 127)
      || new Set(values).size !== values.length) {
      error = 'Enter 2–32 distinct MIDI pitches from 0 to 127, separated by commas.';
      return;
    }
    const pitchesMidi = [...values].sort((left, right) => left - right);
    updateEvent(eventId, { pitchesMidi });
    setInput(eventId, 'chord', pitchesMidi.join(', '));
  }

  function commitHitName(eventId: string, rawValue?: string) {
    const event = draftUnit.events.find(item => item.id === eventId);
    const hitName = (rawValue ?? inputsFor(eventId).hitName).trim();
    setInput(eventId, 'hitName', hitName);
    if (hitName.length > 80 || /[\u0000-\u001f\u007f]/.test(hitName)) {
      error = 'Percussion name must be 80 characters or fewer and contain no control characters.';
      return;
    }
    if (!hitName && event?.hitMidi == null) {
      error = 'Keep a percussion name or enter a General MIDI hit number.';
      return;
    }
    updateEvent(eventId, { hitName: hitName || undefined });
    setInput(eventId, 'hitName', hitName);
  }

  function commitHitMidi(eventId: string, rawValue?: string) {
    const event = draftUnit.events.find(item => item.id === eventId);
    const raw = (rawValue ?? inputsFor(eventId).hitMidi).trim();
    setInput(eventId, 'hitMidi', raw);
    if (!raw) {
      if (!event?.hitName?.trim()) {
        error = 'Keep a percussion name or enter a General MIDI hit number.';
        return;
      }
      updateEvent(eventId, { hitMidi: undefined });
      setInput(eventId, 'hitMidi', '');
      return;
    }
    const hitMidi = Number(raw);
    if (!Number.isInteger(hitMidi) || hitMidi < 0 || hitMidi > 127) {
      error = 'General MIDI hit number must be an integer from 0 to 127.';
      return;
    }
    updateEvent(eventId, { hitMidi });
    setInput(eventId, 'hitMidi', String(hitMidi));
  }

  function commitIntensity(eventId: string, rawValue?: string) {
    const raw = (rawValue ?? inputsFor(eventId).intensity).trim();
    setInput(eventId, 'intensity', raw);
    if (!raw) {
      updateEvent(eventId, { velocity: undefined });
      setInput(eventId, 'intensity', '');
      return;
    }
    const velocity = Number(raw);
    if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) {
      error = 'Intensity must be a MIDI velocity from 1 to 127.';
      return;
    }
    updateEvent(eventId, { velocity });
    setInput(eventId, 'intensity', String(velocity));
  }

  function changeEventKind(eventId: string, nextKind: EventKind) {
    const event = draftUnit.events.find(item => item.id === eventId);
    const voice = draftUnit.voices.find(item => item.id === event?.voiceId);
    if (!event || !voice || !kindsForPart(voice.kind).includes(nextKind)) return;
    if (event.kind === nextKind) return;

    const patch: Record<string, unknown> = { kind: nextKind };
    if (nextKind === 'rest') {
      patch.midi = undefined;
      patch.pitchesMidi = undefined;
      patch.hitName = undefined;
      patch.hitMidi = undefined;
      patch.velocity = undefined;
    } else if (nextKind === 'note') {
      const base = event.kind === 'chord' ? event.pitchesMidi?.[0] : event.kind === 'percussion' ? event.hitMidi : event.midi;
      patch.midi = Number.isInteger(base) && base != null && base >= 0 && base <= 127 ? base : 60;
      patch.pitchesMidi = undefined;
      patch.hitName = undefined;
      patch.hitMidi = undefined;
    } else if (nextKind === 'chord') {
      const base = event.kind === 'note' ? event.midi : event.kind === 'chord' ? event.pitchesMidi?.[0] : 60;
      const safeBase = Number.isInteger(base) && base != null && base >= 0 && base <= 127 ? base : 60;
      patch.pitchesMidi = safeBase <= 120 ? [safeBase, safeBase + 7] : [safeBase - 7, safeBase];
      patch.midi = undefined;
      patch.hitName = undefined;
      patch.hitMidi = undefined;
    } else {
      patch.hitName = event.kind === 'percussion' ? event.hitName ?? 'Crash Cymbal 1' : 'Crash Cymbal 1';
      patch.hitMidi = event.kind === 'percussion' ? event.hitMidi ?? 49 : 49;
      patch.midi = undefined;
      patch.pitchesMidi = undefined;
    }
    updateEvent(eventId, patch);
    const updated = draftUnit.events.find(item => item.id === eventId);
    if (updated) inputDrafts = { ...inputDrafts, ...makeInputs({ ...draftUnit, events: [updated] }) };
  }

  function setNewEventInput(field: keyof NewEventInputs, value: string) {
    newEventInputs = { ...newEventInputs, [field]: value };
  }

  function buildNewEvent(): UnitEvent {
    const voice = draftUnit.voices.find(item => item.id === selectedVoiceId);
    if (!voice) throw new Error('Choose a voice before adding an event.');
    const part = partOptions.find(item => item.id === voice.partId);
    if (!part || !kindsForPart(part.kind).includes(newEventKind)) throw new Error('Choose an event type supported by this part.');
    const startBeat = parseRationalBeat(newEventInputs.startBeat, { nonNegative: true });
    const durationBeats = parseRationalBeat(newEventInputs.durationBeats, { positive: true });
    const endBeat = addRationalBeatsV3(startBeat, durationBeats);
    if (effectiveOccurrenceDuration && compareBeat(endBeat, effectiveOccurrenceDuration) > 0) {
      throw new Error(`The event must end at or before beat ${formatRationalBeat(effectiveOccurrenceDuration)}.`);
    }
    const id = uniqueNamespacedId('event', `${voice.name}-${newEventKind}`, draftUnit.events.map(event => event.id));
    const common = {
      id,
      occurrenceId: candidate.source.occurrenceId,
      partId: voice.partId,
      voiceId: voice.id,
      startBeat,
      durationBeats
    };
    if (newEventKind === 'rest') return { ...common, kind: 'rest' };
    const rawIntensity = newEventInputs.intensity.trim();
    const velocity = rawIntensity ? Number(rawIntensity) : undefined;
    if (velocity != null && (!Number.isInteger(velocity) || velocity < 1 || velocity > 127)) {
      throw new Error('Intensity must be a MIDI velocity from 1 to 127.');
    }
    if (newEventKind === 'note') {
      const rawMidi = newEventInputs.midi.trim();
      const midi = Number(rawMidi);
      if (!rawMidi || !Number.isInteger(midi) || midi < 0 || midi > 127) throw new Error('MIDI pitch must be an integer from 0 to 127.');
      return { ...common, kind: 'note', midi, ...(velocity == null ? {} : { velocity }) };
    }
    if (newEventKind === 'chord') {
      const pitchesMidi = newEventInputs.chord.trim().split(',').map(value => Number(value.trim()));
      if (pitchesMidi.length < 2 || pitchesMidi.length > 32 || pitchesMidi.some(value => !Number.isInteger(value) || value < 0 || value > 127)
        || new Set(pitchesMidi).size !== pitchesMidi.length) {
        throw new Error('Enter 2–32 distinct MIDI pitches from 0 to 127, separated by commas.');
      }
      return { ...common, kind: 'chord', pitchesMidi: [...pitchesMidi].sort((left, right) => left - right), ...(velocity == null ? {} : { velocity }) };
    }
    const hitName = newEventInputs.hitName.trim();
    const rawHitMidi = newEventInputs.hitMidi.trim();
    const hitMidi = rawHitMidi ? Number(rawHitMidi) : undefined;
    if (hitName.length > 80 || /[\u0000-\u001f\u007f]/.test(hitName)) throw new Error('Percussion name must be 80 characters or fewer and contain no control characters.');
    if (!hitName && hitMidi == null) throw new Error('Enter a percussion name or General MIDI hit number.');
    if (hitMidi != null && (!Number.isInteger(hitMidi) || hitMidi < 0 || hitMidi > 127)) throw new Error('General MIDI hit number must be an integer from 0 to 127.');
    return { ...common, kind: 'percussion', ...(hitName ? { hitName } : {}), ...(hitMidi == null ? {} : { hitMidi }), ...(velocity == null ? {} : { velocity }) };
  }

  function overlaps(leftStart: RationalBeat, leftEnd: RationalBeat, rightStart: RationalBeat, rightEnd: RationalBeat): boolean {
    return compareBeat(leftStart, rightEnd) < 0 && compareBeat(rightStart, leftEnd) < 0;
  }

  function splitExplicitRests(unit: FailedUnit, voiceId: string, newEvent: UnitEvent): UnitEvent[] {
    const newEnd = addRationalBeatsV3(newEvent.startBeat, newEvent.durationBeats);
    const targetEvents = unit.events.filter(event => event.voiceId === voiceId);
    const noteCollisions = targetEvents.filter(event => event.kind !== 'rest'
      && overlaps(event.startBeat, addRationalBeatsV3(event.startBeat, event.durationBeats), newEvent.startBeat, newEnd));
    if (noteCollisions.length) {
      throw new Error(`This event overlaps existing ${noteCollisions.length === 1 ? 'music event' : 'music events'} in this voice. Move the event or edit the overlapping music first; existing notes are never removed automatically.`);
    }
    const restCollisions = targetEvents.filter(event => event.kind === 'rest'
      && overlaps(event.startBeat, addRationalBeatsV3(event.startBeat, event.durationBeats), newEvent.startBeat, newEnd));
    if (newEvent.kind === 'rest' && restCollisions.length) {
      throw new Error('This voice already has an intentional rest covering that beat range.');
    }

    const nextEvents: UnitEvent[] = [];
    const usedIds = unit.events.map(event => event.id);
    for (const event of unit.events) {
      if (event.voiceId !== voiceId || event.kind !== 'rest'
        || !overlaps(event.startBeat, addRationalBeatsV3(event.startBeat, event.durationBeats), newEvent.startBeat, newEnd)) {
        nextEvents.push(event);
        continue;
      }
      const restEnd = addRationalBeatsV3(event.startBeat, event.durationBeats);
      const fragments: Array<{ startBeat: RationalBeat; endBeat: RationalBeat }> = [];
      if (compareBeat(event.startBeat, newEvent.startBeat) < 0) {
        fragments.push({ startBeat: event.startBeat, endBeat: newEvent.startBeat });
      }
      if (compareBeat(newEnd, restEnd) < 0) {
        fragments.push({ startBeat: newEnd, endBeat: restEnd });
      }
      const references = eventReferenceLabels(unit, event.id);
      if (!fragments.length && references.length) {
        throw new Error(`This rest is referenced by ${references.join(' and ')}. It cannot be removed without changing those references.`);
      }
      fragments.forEach((fragment, index) => {
        const id = index === 0 ? event.id : uniqueNamespacedId('rest', `${event.id}-remainder`, usedIds);
        usedIds.push(id);
        nextEvents.push({
          ...event,
          id,
          startBeat: structuredClone(fragment.startBeat),
          durationBeats: subtractBeat(fragment.endBeat, fragment.startBeat)
        });
      });
    }
    return nextEvents;
  }

  function addEvent() {
    if (busy || localBusy || proposal || !selectedVoice) return;
    try {
      const event = buildNewEvent();
      const nextEvents = splitExplicitRests(draftUnit, selectedVoice.id, event);
      const nextUnit = { ...draftUnit, events: [...nextEvents, event] };
      const nextInputs = { ...inputDrafts };
      const retainedIds = new Set(nextEvents.map(item => item.id));
      for (const eventId of Object.keys(nextInputs)) if (!retainedIds.has(eventId)) delete nextInputs[eventId];
      const previousById = new Map(draftUnit.events.map(item => [item.id, item]));
      for (const nextEvent of nextEvents) {
        const previous = previousById.get(nextEvent.id);
        if (!previous || compareBeat(previous.startBeat, nextEvent.startBeat) !== 0
          || compareBeat(previous.durationBeats, nextEvent.durationBeats) !== 0) {
          nextInputs[nextEvent.id] = makeInputs({ ...nextUnit, events: [nextEvent] })[nextEvent.id];
        }
      }
      nextInputs[event.id] = makeInputs({ ...nextUnit, events: [event] })[event.id];
      draftUnit = nextUnit;
      inputDrafts = nextInputs;
      error = '';
      status = `${eventTypeLabel(event)} added. Any overlapping intentional rest was split exactly; existing notes and chords were preserved.`;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'The event could not be added.';
    }
  }

  function deleteEvent(eventId: string) {
    const references = eventReferenceLabels(draftUnit, eventId);
    if (references.length) {
      error = `This event is referenced by ${references.join(' and ')} and cannot be deleted without updating those references.`;
      return;
    }
    draftUnit = { ...draftUnit, events: draftUnit.events.filter(event => event.id !== eventId) };
    const nextInputs = { ...inputDrafts };
    delete nextInputs[eventId];
    inputDrafts = nextInputs;
    error = '';
    status = 'Event removed from this correction draft. The saved section is unchanged until a correction is reviewed and kept.';
  }

  function isEventChanged(eventId: string): boolean {
    const before = originalUnit.events.find(event => event.id === eventId);
    const after = draftUnit.events.find(event => event.id === eventId);
    return !before || !after || JSON.stringify(before) !== JSON.stringify(after);
  }

  function eventSound(event: UnitEvent | undefined): string {
    if (!event) return 'Removed';
    if (event.kind === 'rest') return 'Rest';
    if (event.kind === 'note') return `MIDI ${event.midi ?? '—'}`;
    if (event.kind === 'chord') return `Chord · ${(event.pitchesMidi ?? []).join(', ') || 'no pitches'}`;
    const name = event.hitName?.trim() || 'Percussion hit';
    return `${name}${event.hitMidi == null ? '' : ` · GM ${event.hitMidi}`}`;
  }

  function eventTypeLabel(event: UnitEvent): string {
    return event.kind === 'percussion' ? 'Percussion hit' : event.kind === 'chord' ? 'Chord' : event.kind === 'rest' ? 'Rest' : 'Note';
  }

  function pretty(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value);
  }

  function addMotifPlacement(){
    if(busy||localBusy||proposal)return;
    try{if(!effectiveOccurrenceDuration)throw new Error('The section duration is unavailable.');draftUnit=addFailedUnitMotif(draftUnit,{motifId,relation:motifRelation,startBeat:motifStart,durationBeats:motifDuration,eventIds:motifEvents},{motifs:availableMotifs,duration:effectiveOccurrenceDuration});motifEvents=[];error='';status='Added a motif placement. Review its exact change before keeping it.';}
    catch(cause){error=cause instanceof Error?cause.message:'The placement could not be added.';}
  }
  function removeMotifPlacement(index:number){
    if(busy||localBusy||proposal)return;
    try{draftUnit=removeFailedUnitMotif(draftUnit,index);error='';status='Removed a motif placement from this draft. Written events are unchanged.';}
    catch(cause){error=cause instanceof Error?cause.message:'The placement could not be removed.';}
  }
  async function submitCorrection() {
    if (busy || localBusy || proposal || (!changedCount && !motifsChanged) || !reason.trim()) return;
    localBusy = true;
    error = '';
    status = '';
    try {
      await onPropose({ correctedUnit: structuredClone(draftUnit), reason: reason.trim() });
      status = 'Correction sent for review. Nothing has been kept yet.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'The section correction could not be reviewed.';
    } finally {
      localBusy = false;
    }
  }

  async function decide(action: 'keep' | 'dismiss') {
    if (busy || localBusy || !proposal) return;
    localBusy = true;
    error = '';
    status = '';
    try {
      if (action === 'keep') await onKeep();
      else await onDismiss();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'That correction decision could not be saved.';
    } finally {
      localBusy = false;
    }
  }
</script>

<section class="failed-unit" aria-label="Review a failed composition section">
  <header class="section-header">
    <div>
      <p class="eyebrow">Saved composition work</p>
      <h3>Correct one failed section</h3>
      <p class="section-name">{candidate.source.occurrenceId}</p>
    </div>
    {#if !proposal}<span class="change-count">{changedCount} changed {changedCount === 1 ? 'event' : 'events'}{motifsChanged?' · motif placements changed':''}</span>{/if}
  </header>

  <p class="boundary">This correction is limited to the failed section. Completed sections stay saved. The full arrangement still needs final review.</p>

  {#if proposal}
    <section class="proposal-review" aria-label="Server-reviewed section correction">
      <div class="proposal-heading">
        <div><h4>Review section correction</h4><p>{proposal.status}</p></div>
      </div>
      <p class="reason">{proposal.reason}</p>
      <div class="review-music">
        <div>
          <h5>Musical changes</h5>
          <p class="review-intro">The table lists added, removed, and edited events, including before-and-after type, timing, voice, sound, and intensity. Empty optional fields and other section details are summarized separately.</p>
        </div>
        {#if proposalEventRows.length}
          <div class="review-table-scroll">
            <table class="review-table">
              <thead>
                <tr><th scope="col">Event</th><th scope="col">Voice</th><th scope="col">Type</th><th scope="col">Start beat</th><th scope="col">Duration</th><th scope="col">Sound</th><th scope="col">Intensity</th></tr>
              </thead>
              <tbody>
                {#each proposalEventRows as row (row.id)}
                  <tr>
                    <th scope="row"><span>{row.id}</span><small>{row.before ? row.after ? 'Edited' : 'Removed' : 'Added'} · {row.after ? eventTypeLabel(row.after) : row.before ? eventTypeLabel(row.before) : 'Event'}</small></th>
                    <td><span class="review-value">{row.beforeVoice}</span><span class="review-arrow">→</span><span class="review-value">{row.afterVoice}</span></td>
                    <td><span class="review-value">{row.before ? eventTypeLabel(row.before) : 'Not present'}</span><span class="review-arrow">→</span><span class="review-value">{row.after ? eventTypeLabel(row.after) : 'Not present'}</span></td>
                    <td><span class="review-value">{eventFieldValue(row.before, 'startBeat', originalUnit)}</span><span class="review-arrow">→</span><span class="review-value">{eventFieldValue(row.after, 'startBeat', proposal.correctedUnit)}</span></td>
                    <td><span class="review-value">{eventFieldValue(row.before, 'durationBeats', originalUnit)}</span><span class="review-arrow">→</span><span class="review-value">{eventFieldValue(row.after, 'durationBeats', proposal.correctedUnit)}</span></td>
                    <td><span class="review-value">{eventSoundForReview(row.before)}</span><span class="review-arrow">→</span><span class="review-value">{eventSoundForReview(row.after)}</span></td>
                    <td><span class="review-value">{eventFieldValue(row.before, 'velocity', originalUnit)}</span><span class="review-arrow">→</span><span class="review-value">{eventFieldValue(row.after, 'velocity', proposal.correctedUnit)}</span></td>
                  </tr>
                  {#if row.otherChanges.length}
                    <tr class="review-details-row"><td colspan="7">{#each row.otherChanges as detail, index}{#if index}<span> · </span>{/if}{detail}{/each}</td></tr>
                  {/if}
                {/each}
              </tbody>
            </table>
          </div>
        {:else}
          <p class="review-intro">No event additions, removals, or musical changes were recorded.</p>
        {/if}
      </div>
      {#if proposalMetadataItems.length}
        <section class="metadata-review" aria-label="Other server-reviewed changes">
          <h5>Other server changes</h5>
          <ul>
            {#each proposalMetadataItems as item (item.key)}<li>{item.label}</li>{/each}
          </ul>
        </section>
      {/if}
      <details class="technical-diff">
        <summary>Exact technical diff · {serverChangeCount} recorded changes</summary>
        <pre>{pretty(proposal.changes)}</pre>
      </details>
      <p class="saved-state">The corrected section is saved as a proposal. Keeping it will update the run; dismissing it leaves the saved sections unchanged.</p>
      <div class="actions">
        <button disabled={busy || localBusy} onclick={() => void decide('keep')}>Keep section correction</button>
        <button class="secondary" disabled={busy || localBusy} onclick={() => void decide('dismiss')}>Dismiss correction</button>
      </div>
    </section>
  {:else}
    <section class="voice-tools" aria-label="Add a voice to the failed section">
      <div>
        <h4>Add an independent voice</h4>
        <p>Choose a planned part and give it a separate musical line. It starts with an intentional rest across the full {occurrenceDurationSource}.</p>
      </div>
      <div class="tool-fields">
        <label>Part
          <select value={selectedNewVoicePartId} disabled={busy || localBusy || !partOptions.length} onchange={e => chooseNewVoicePart(e.currentTarget.value)}>
            {#each partOptions as part (part.id)}<option value={part.id}>{part.name} · {part.kind === 'percussion' ? 'Percussion' : part.kind === 'vocal' ? 'Voice' : 'Pitched'}</option>{/each}
          </select>
        </label>
        <label>Voice name
          <input type="text" maxlength="160" value={newVoiceName} disabled={busy || localBusy} oninput={e => newVoiceName = e.currentTarget.value} />
        </label>
      </div>
      <div class="tool-action">
        <button class="secondary" disabled={busy || localBusy || !selectedNewVoicePart || !effectiveOccurrenceDuration} onclick={addVoice}>Add voice with full-section rest</button>
        {#if !effectiveOccurrenceDuration}<small>The retained section does not provide a usable end beat.</small>{/if}
      </div>
    </section>

    <label class="voice-picker">Voice to edit
      <select bind:value={selectedVoiceId} disabled={busy || localBusy}>
        {#each draftUnit.voices as voice (voice.id)}
          <option value={voice.id}>{voice.name}</option>
        {/each}
      </select>
    </label>

    <div class="event-list" aria-label="Events in selected voice">
      {#each visibleEvents as event, index (event.id)}
        {@const before = originalUnit.events.find(item => item.id === event.id)}
        {@const eventInputs = inputsFor(event.id)}
        {@const references = eventReferenceLabels(draftUnit, event.id)}
        <article class:changed={isEventChanged(event.id)} class="event-card">
          <header class="event-heading">
            <div>
              <h4>{selectedVoice?.name ?? 'Voice'} · {eventTypeLabel(event)} {index + 1}</h4>
              <small>{event.id}</small>
            </div>
            {#if isEventChanged(event.id)}<span class="edited-label">Edited</span>{/if}
            <button class="delete-event secondary" type="button" disabled={busy || localBusy || references.length > 0} title={references.length ? `Referenced by ${references.join(' and ')}; delete is disabled.` : 'Remove this event from the correction draft.'} onclick={() => deleteEvent(event.id)}>Delete event</button>
          </header>
          <div class="comparison">
            <p><span>Saved</span> Beat {formatRationalBeat(before?.startBeat ?? event.startBeat)} · {formatRationalBeat(before?.durationBeats ?? event.durationBeats)} beats · {eventSound(before)}</p>
            <p><span>Edited</span> Beat {formatRationalBeat(event.startBeat)} · {formatRationalBeat(event.durationBeats)} beats · {eventSound(event)}</p>
          </div>
          <div class="event-fields">
            <label>Event type
              <select value={event.kind} disabled={busy || localBusy} aria-label={`Event type for event ${index + 1}`} onchange={e => changeEventKind(event.id, e.currentTarget.value as EventKind)}>
                {#each kindsForPart(selectedVoice?.kind ?? 'pitched') as kind}<option value={kind}>{kind === 'note' ? 'Note' : kind === 'chord' ? 'Chord' : kind === 'percussion' ? 'Percussion hit' : 'Rest'}</option>{/each}
                {#if !kindsForPart(selectedVoice?.kind ?? 'pitched').includes(event.kind)}<option value={event.kind}>{eventTypeLabel(event)} · current</option>{/if}
              </select>
            </label>
            <label>Start beat
              <input type="text" inputmode="text" value={eventInputs.startBeat} disabled={busy || localBusy} aria-label={`Start beat for event ${index + 1}`} oninput={e => setInput(event.id, 'startBeat', e.currentTarget.value)} onchange={e => commitBeat(event.id, 'startBeat', e.currentTarget.value)} />
            </label>
            <label>Duration in beats
              <input type="text" inputmode="text" value={eventInputs.durationBeats} disabled={busy || localBusy} aria-label={`Duration for event ${index + 1}`} oninput={e => setInput(event.id, 'durationBeats', e.currentTarget.value)} onchange={e => commitBeat(event.id, 'durationBeats', e.currentTarget.value)} />
            </label>
            {#if event.kind === 'note'}
              <label>MIDI pitch
                <input type="number" min="0" max="127" step="1" value={eventInputs.midi} disabled={busy || localBusy} aria-label={`MIDI pitch for event ${index + 1}`} oninput={e => setInput(event.id, 'midi', e.currentTarget.value)} onchange={e => commitMidi(event.id, e.currentTarget.value)} />
              </label>
            {:else if event.kind === 'chord'}
              <label>Chord pitches
                <input type="text" value={eventInputs.chord} disabled={busy || localBusy} aria-label={`Chord pitches for event ${index + 1}`} oninput={e => setInput(event.id, 'chord', e.currentTarget.value)} onchange={e => commitChord(event.id, e.currentTarget.value)} />
              </label>
            {:else if event.kind === 'percussion'}
              <label>Hit name
                <input type="text" maxlength="80" value={eventInputs.hitName} disabled={busy || localBusy} aria-label={`Percussion name for event ${index + 1}`} oninput={e => setInput(event.id, 'hitName', e.currentTarget.value)} onchange={e => commitHitName(event.id, e.currentTarget.value)} />
              </label>
              <label>General MIDI hit
                <input type="number" min="0" max="127" step="1" value={eventInputs.hitMidi} disabled={busy || localBusy} aria-label={`General MIDI hit for event ${index + 1}`} oninput={e => setInput(event.id, 'hitMidi', e.currentTarget.value)} onchange={e => commitHitMidi(event.id, e.currentTarget.value)} />
              </label>
            {:else}
              <p class="rest-label">This event is an intentional rest.</p>
            {/if}
            {#if event.kind !== 'rest'}
              <label>Intensity
                <input type="number" min="1" max="127" step="1" value={eventInputs.intensity} disabled={busy || localBusy} aria-label={`Intensity MIDI velocity for event ${index + 1}`} oninput={e => setInput(event.id, 'intensity', e.currentTarget.value)} onchange={e => commitIntensity(event.id, e.currentTarget.value)} />
                <small>Optional MIDI velocity 1–127. Empty uses the original default ({defaultEventVelocity(event)}).</small>
              </label>
            {/if}
          </div>
        </article>
      {:else}
        <p class="empty">This voice has no editable events.</p>
      {/each}
    </div>

    {#if selectedVoice}
      <section class="add-event" aria-label="Add a musical event">
        <div>
          <h4>Add an event to {selectedVoice.name}</h4>
          <p>Exact rational beats are supported. An added event splits only overlapping rests; an overlap with existing music is blocked.</p>
        </div>
        <div class="event-fields">
          <label>Event type
            <select bind:value={newEventKind} disabled={busy || localBusy}>
              {#each eventKindOptions as kind}<option value={kind}>{kind === 'note' ? 'Note' : kind === 'chord' ? 'Chord' : kind === 'percussion' ? 'Percussion hit' : 'Rest'}</option>{/each}
            </select>
          </label>
          <label>Start beat
            <input type="text" inputmode="text" value={newEventInputs.startBeat} disabled={busy || localBusy} oninput={e => setNewEventInput('startBeat', e.currentTarget.value)} />
          </label>
          <label>Duration in beats
            <input type="text" inputmode="text" value={newEventInputs.durationBeats} disabled={busy || localBusy} oninput={e => setNewEventInput('durationBeats', e.currentTarget.value)} />
          </label>
          {#if newEventKind === 'note'}
            <label>MIDI pitch
              <input type="number" min="0" max="127" step="1" value={newEventInputs.midi} disabled={busy || localBusy} oninput={e => setNewEventInput('midi', e.currentTarget.value)} />
            </label>
          {:else if newEventKind === 'chord'}
            <label>Chord pitches
              <input type="text" value={newEventInputs.chord} disabled={busy || localBusy} oninput={e => setNewEventInput('chord', e.currentTarget.value)} />
            </label>
          {:else if newEventKind === 'percussion'}
            <label>Percussion sound
              <input type="text" maxlength="80" value={newEventInputs.hitName} disabled={busy || localBusy} oninput={e => setNewEventInput('hitName', e.currentTarget.value)} />
            </label>
            <label>General MIDI hit
              <input type="number" min="0" max="127" step="1" value={newEventInputs.hitMidi} disabled={busy || localBusy} oninput={e => setNewEventInput('hitMidi', e.currentTarget.value)} />
            </label>
          {/if}
          {#if newEventKind !== 'rest'}
            <label>Intensity
              <input type="number" min="1" max="127" step="1" value={newEventInputs.intensity} disabled={busy || localBusy} aria-label="New event intensity MIDI velocity" oninput={e => setNewEventInput('intensity', e.currentTarget.value)} />
              <small>Optional MIDI velocity 1–127. Empty uses the original default.</small>
            </label>
          {/if}
        </div>
        <button class="secondary" type="button" disabled={busy || localBusy} onclick={addEvent}>Add event</button>
      </section>
    {/if}

    <section class="voice-tools" aria-label="Recurring idea placements">
      <h4>Link written music to a recurring idea</h4>
      <p>These links identify which existing events realize an approved idea. They do not change notes or replace the full musical review.</p>
      {#each motifPlacements as placement,index}
        <article><p>{placement.motifId} · {placement.relation} · beat {formatRationalBeat(placement.startBeat)} · {formatRationalBeat(placement.durationBeats)} beats · {placement.eventIds?.length??0} events</p><details><summary>Linked event identities</summary><p>{placement.eventIds?.join(', ')}</p></details><button type="button" disabled={busy||localBusy} onclick={()=>removeMotifPlacement(index)}>Remove placement {index+1}</button></article>
      {/each}
      <label>Recurring idea<select bind:value={motifId} disabled={busy||localBusy}><option value="">Choose a reviewed idea</option>{#each availableMotifs as motif}<option value={motif.id}>{motif.id} · {motif.description}</option>{/each}</select></label>
      <label>Relationship<select bind:value={motifRelation} disabled={busy||localBusy}>{#each motifRelations as relation}<option value={relation}>{relation}</option>{/each}</select></label>
      <div class="tool-fields"><label>Placement start beat<input bind:value={motifStart} disabled={busy||localBusy}/></label><label>Placement duration in beats<input bind:value={motifDuration} disabled={busy||localBusy}/></label></div>
      <fieldset disabled={busy||localBusy}><legend>Written events in the selected voice</legend>
        <button type="button" onclick={()=>motifEvents=visibleEvents.map(event=>event.id)}>Select this voice's events</button><button type="button" onclick={()=>motifEvents=[]}>Clear event selection</button>
        {#each visibleEvents as event(event.id)}<label class="check"><input type="checkbox" bind:group={motifEvents} value={event.id}/>{event.id} · beat {formatRationalBeat(event.startBeat)} · {event.kind}</label>{/each}
      </fieldset>
      <p>{motifEvents.length} events selected. The server checks exact ranges, prior motif history and source locks before a proposal can be kept.</p>
      <button type="button" disabled={busy||localBusy||!motifId||!motifDuration.trim()||!motifEvents.length} onclick={addMotifPlacement}>Add motif placement</button>
    </section>
    <p class="preserved">Harmony, groove, transitions, ending, lyrics and untouched event data travel with the correction unchanged. Motif placement changes are included in the exact reviewed diff.</p>
    <label>Reason for the correction
      <textarea bind:value={reason} maxlength="2000" rows="3" disabled={busy || localBusy} placeholder="Explain what this change fixes."></textarea>
    </label>
    <button disabled={busy || localBusy || (changedCount === 0 && !motifsChanged) || !reason.trim()} onclick={() => void submitCorrection()}>
      {busy || localBusy ? 'Reviewing section correction…' : 'Review section correction'}
    </button>
  {/if}

  {#if error}<p class="message error" role="alert">{error}</p>{/if}
  {#if status}<p class="message" role="status">{status}</p>{/if}
</section>

<style>
  .failed-unit { display: grid; gap: 14px; padding: 16px; border: 1px solid var(--line, #363641); border-radius: 12px; background: var(--card-bg, #14151b); color: var(--text-primary, #f3f0ea); }
  .section-header, .event-heading, .proposal-heading, .actions { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  h3, h4, p { margin: 0; }
  h3 { font-size: 18px; }
  h4 { font-size: 15px; }
  .eyebrow { margin-bottom: 4px; color: var(--muted, #a7a7b4); font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
  .section-name { margin-top: 4px; color: var(--muted, #b7b7c2); }
  .change-count, .edited-label { padding: 4px 9px; border: 1px solid var(--line, #454550); border-radius: 999px; color: var(--cyan, #82ddd5); font-size: 12px; white-space: nowrap; }
  .boundary, .preserved, .saved-state { color: var(--muted, #c1c1ca); line-height: 1.45; }
  label { display: grid; gap: 6px; font-size: 13px; }
  input, select, textarea, button { font: inherit; color: inherit; border: 1px solid var(--line, #43434d); background: var(--control-bg, #22232b); border-radius: 8px; padding: 9px; }
  button { cursor: pointer; }
  button:disabled { opacity: .52; cursor: default; }
  .secondary { background: transparent; }
  .voice-picker { max-width: 440px; }
  .voice-tools, .add-event { display: grid; gap: 12px; padding: 13px; border: 1px solid var(--line, #363641); border-radius: 10px; background: color-mix(in srgb, var(--card-bg, #14151b) 72%, var(--control-bg, #22232b)); }
  .voice-tools p, .add-event p, .tool-action small { color: var(--muted, #b7b7c2); font-size: 13px; line-height: 1.45; }
  .tool-fields { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
  .tool-action { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .delete-event { margin-left: auto; }
  .event-list { display: grid; gap: 10px; max-height: 640px; overflow: auto; padding-right: 2px; }
  .event-card, .proposal-review { display: grid; gap: 12px; padding: 13px; border: 1px solid var(--line, #363641); border-radius: 10px; }
  .review-music, .metadata-review { display: grid; gap: 10px; }
  .review-music h5, .metadata-review h5 { margin: 0; font-size: 14px; }
  .review-intro { color: var(--muted, #b7b7c2); font-size: 13px; line-height: 1.45; }
  .review-table-scroll { max-width: 100%; overflow-x: auto; border: 1px solid var(--line, #363641); border-radius: 8px; }
  .review-table { width: 100%; min-width: 860px; border-collapse: collapse; font-size: 13px; }
  .review-table th, .review-table td { padding: 9px 10px; border-bottom: 1px solid var(--line, #363641); text-align: left; vertical-align: top; }
  .review-table thead th { color: var(--muted, #b7b7c2); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
  .review-table tbody tr:last-child th, .review-table tbody tr:last-child td { border-bottom: 0; }
  .review-table tbody th { max-width: 260px; font-weight: 600; overflow-wrap: anywhere; }
  .review-table tbody th small { display: block; margin-top: 4px; color: var(--muted, #9f9fac); font-weight: 400; }
  .review-table td { min-width: 105px; }
  .review-value { display: block; color: var(--text-primary, #f3f0ea); overflow-wrap: anywhere; }
  .review-arrow { display: block; margin: 2px 0; color: var(--cyan, #82ddd5); }
  .review-details-row td { color: var(--muted, #b7b7c2); font-size: 12px; }
  .metadata-review ul { display: grid; gap: 6px; margin: 0; padding-left: 19px; color: var(--muted, #c1c1ca); font-size: 13px; line-height: 1.45; }
  .technical-diff { border-top: 1px solid var(--line, #363641); padding-top: 10px; }
  .event-card.changed { border-color: color-mix(in srgb, var(--cyan, #82ddd5) 55%, var(--line, #363641)); }
  .event-heading small { display: block; margin-top: 4px; color: var(--muted, #92929e); overflow-wrap: anywhere; }
  .comparison { display: grid; gap: 5px; color: var(--muted, #b7b7c2); font-size: 13px; }
  .comparison span { display: inline-block; min-width: 52px; color: var(--text-primary, #f3f0ea); font-weight: 600; }
  .event-fields { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
  .rest-label, .empty { align-self: end; color: var(--muted, #b7b7c2); font-size: 13px; }
  .proposal-review pre { max-height: 320px; overflow: auto; padding: 12px; border: 1px solid var(--line, #363641); border-radius: 8px; background: var(--control-bg, #22232b); white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; }
  summary { cursor: pointer; }
  .message { color: var(--muted, #b7b7c2); }
  .error { color: var(--danger, #ff9b9b); }
  @media (max-width: 620px) { .event-fields { grid-template-columns: 1fr 1fr; } .comparison p { display: grid; gap: 3px; } }
</style>

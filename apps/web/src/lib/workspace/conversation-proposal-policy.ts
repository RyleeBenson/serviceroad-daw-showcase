import type { CoproducerProposal, ConversationPassage } from '$lib/control-api';

type ConnectedSongPitchEdit = Extract<CoproducerProposal['operations'][number], { type: 'edit_connected_song_pitches' }>;
type ConnectedSongRhythmEdit = Extract<CoproducerProposal['operations'][number], { type: 'edit_connected_song_rhythm' }>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>`${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

// Mirrors control-plane stableJson: object keys sort lexically and arrays retain order.
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Small synchronous SHA-256 for the synchronous proposal coverage path.
function sha256Hex(text: string): string {
  const constants = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];
  const bytes = new TextEncoder().encode(text);
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes); padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);
  const hash = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const words = new Uint32Array(64);
  const rotate = (value: number, count: number) => (value >>> count) | (value << (32 - count));
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4, false);
    for (let index = 16; index < 64; index++) {
      const x = words[index - 15], y = words[index - 2];
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }
    let [a,b,c,d,e,f,g,h] = hash;
    for (let index = 0; index < 64; index++) {
      const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const t1 = (h + s1 + choice + constants[index] + words[index]) >>> 0;
      const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + majority) >>> 0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    hash[0]=(hash[0]+a)>>>0; hash[1]=(hash[1]+b)>>>0; hash[2]=(hash[2]+c)>>>0; hash[3]=(hash[3]+d)>>>0;
    hash[4]=(hash[4]+e)>>>0; hash[5]=(hash[5]+f)>>>0; hash[6]=(hash[6]+g)>>>0; hash[7]=(hash[7]+h)>>>0;
  }
  return hash.map(value => value.toString(16).padStart(8, '0')).join('');
}

export function passageIsInspectable(passage: ConversationPassage): boolean {
  const ticks = passage.meter?.numerator * 16 / passage.meter?.denominator;
  return passage.schemaVersion === 1 && /^[0-9a-f-]{36}$/i.test(passage.sequenceId)
    && Number.isInteger(passage.barCount) && passage.barCount >= 1 && passage.barCount <= 8
    && Number.isInteger(ticks) && ticks > 0
    && Number.isInteger(passage.tempoBpm) && passage.tempoBpm >= 30 && passage.tempoBpm <= 300
    && !!passage.abc?.text && /^[a-f0-9]{64}$/.test(passage.abc.sha256) && /^[a-f0-9]{64}$/.test(passage.contentSha256)
    && Array.isArray(passage.tracks) && passage.tracks.length > 0 && passage.tracks.every(track=>
      Array.isArray(track.events) && track.events.length > 0 && track.events.every(event=>
        /^[0-9a-f-]{36}$/i.test(event.eventId) && Number.isInteger(event.barOffset) && event.barOffset >= 0 && event.barOffset < passage.barCount
        && Number.isInteger(event.start16th) && event.start16th >= 0 && Number.isInteger(event.duration16ths) && event.duration16ths > 0
        && event.start16th + event.duration16ths <= ticks
        && (event.kind === 'rest' ? event.midi == null : event.kind === 'note' && Number.isInteger(event.midi) && event.midi! >= 0 && event.midi! <= 127)));
}

export function connectedSongPitchEditIsCovered(item: CoproducerProposal, operation: ConnectedSongPitchEdit): boolean {
  const before = item.beforeDocument;
  const after = item.afterDocument;
  const prior = before.composition;
  const next = after.composition;
  if (item.operations.length !== 1 || operation.basePlanRevisionId.toLowerCase() !== item.baseRevisionId.toLowerCase()
      || !prior || !next || prior.schemaVersion !== 2 || next.schemaVersion !== 2
      || !/^[a-f0-9]{64}$/.test(operation.baseCompositionSha256)
      || !/^[0-9a-f-]{36}$/i.test(operation.requestMessageId)
      || !/^[0-9a-f-]{36}$/i.test(operation.sectionInstanceId)
      || !/^[0-9a-f-]{36}$/i.test(operation.partId)
      || !Number.isInteger(operation.firstBar) || !Number.isInteger(operation.barCount) || operation.barCount < 1
      || operation.changes.length < 1 || operation.changes.length > 128) return false;
  const section = prior.sections.find(value => value.sectionInstanceId.toLowerCase() === operation.sectionInstanceId.toLowerCase());
  const part = prior.parts.find(value => value.id.toLowerCase() === operation.partId.toLowerCase());
  if (!section || !part || operation.firstBar !== section.firstBar || operation.barCount !== section.barCount
      || !section.partIds?.some(id => id.toLowerCase() === part.id.toLowerCase())
      || next.reviewState !== 'review_required' || next.userAccepted !== false
      || prior.userAccepted !== false || prior.rendererExport.status !== 'blocked' || prior.rendererExport.abc !== null
      || next.rendererExport.status !== 'blocked' || next.rendererExport.abc !== null) return false;
  const beforeEvents = new Map(prior.score.events.map(event => [event.eventId.toLowerCase(), event]));
  const changes = new Map<string, number>();
  for (const change of operation.changes) {
    const eventId = change.eventId.toLowerCase();
    const event = beforeEvents.get(eventId);
    if (!/^[0-9a-f-]{36}$/i.test(change.eventId) || changes.has(eventId) || !event
        || event.kind !== 'note' || event.midi !== change.beforeMidi
        || !Number.isInteger(change.beforeMidi) || !Number.isInteger(change.afterMidi)
        || change.beforeMidi === change.afterMidi || change.afterMidi < 24 || change.afterMidi > 96
        || event.partId.toLowerCase() !== part.id.toLowerCase()
        || event.sectionInstanceId.toLowerCase() !== section.sectionInstanceId.toLowerCase()
        || event.bar < section.firstBar || event.bar >= section.firstBar + section.barCount) return false;
    changes.set(eventId, change.afterMidi);
  }
  const expectedEvents = prior.score.events.map(event => {
    const midi = changes.get(event.eventId.toLowerCase());
    return midi === undefined ? event : { ...event, midi };
  });
  if (!same(expectedEvents, next.score.events) || !same(prior.score.tracks, next.score.tracks)
      || next.score.editProvenance.length !== prior.score.editProvenance.length + 1
      || !same(prior.score.editProvenance, next.score.editProvenance.slice(0, -1))) return false;
  const receipt = next.score.editProvenance.at(-1);
  if (!receipt) return false;
  if (receipt.requestMessageId.toLowerCase() !== operation.requestMessageId.toLowerCase()
      || receipt.basePlanRevisionId.toLowerCase() !== operation.basePlanRevisionId.toLowerCase()
      || receipt.baseCompositionSha256 !== operation.baseCompositionSha256
      || receipt.sectionInstanceId.toLowerCase() !== operation.sectionInstanceId.toLowerCase()
      || receipt.partId.toLowerCase() !== operation.partId.toLowerCase()
      || receipt.firstBar !== operation.firstBar || receipt.barCount !== operation.barCount
      || receipt.applicationState !== 'proposal' || receipt.proposalId !== null || receipt.appliedPlanRevisionId !== null
      || receipt.authorship !== 'model_assisted'
      || !same(receipt.changes, operation.changes)
      || !same(receipt.eventIds.map(id => id.toLowerCase()).sort(), [...changes.keys()].sort())) return false;
  if (prior.reviewState === next.reviewState || prior.rendererExport.status !== next.rendererExport.status
      || prior.rendererExport.abc !== next.rendererExport.abc || prior.importReceipt.scoreSha256 !== next.importReceipt.scoreSha256
      || !next.rehearsal.sectionTunes.every(tune => /^[a-f0-9]{64}$/.test(tune.sha256) && !!tune.abc)
      || !/^[a-f0-9]{64}$/.test(next.rehearsal.sha256) || !next.rehearsal.abc) return false;
  const beforeDocument = structuredClone(before) as unknown as Record<string, unknown>;
  const afterDocument = structuredClone(after) as unknown as Record<string, unknown>;
  const stripEditableComposition = (document: Record<string, unknown>) => {
    const composition = document.composition as Record<string, unknown>;
    const score = composition.score as Record<string, unknown>;
    delete score.events;
    delete score.editProvenance;
    delete composition.rehearsal;
    delete composition.reviewState;
  };
  stripEditableComposition(beforeDocument);
  stripEditableComposition(afterDocument);
  return same(beforeDocument, afterDocument);
}

export function connectedSongRhythmEditIsCovered(item: CoproducerProposal, operation: ConnectedSongRhythmEdit): boolean {
  const before = item.beforeDocument, after = item.afterDocument;
  const prior = before.composition, next = after.composition;
  if (item.operations.length !== 1 || operation.basePlanRevisionId.toLowerCase() !== item.baseRevisionId.toLowerCase()
      || !prior || !next || prior.schemaVersion !== 2 || next.schemaVersion !== 2
      || !/^[a-f0-9]{64}$/.test(operation.baseCompositionSha256)
      || !/^[0-9a-f-]{36}$/i.test(operation.requestMessageId)
      || !/^[0-9a-f-]{36}$/i.test(operation.sectionInstanceId) || !/^[0-9a-f-]{36}$/i.test(operation.partId)
      || !Number.isInteger(operation.firstBar) || !Number.isInteger(operation.barCount) || operation.barCount < 1
      || !Array.isArray(operation.changes) || operation.changes.length < 1 || operation.changes.length > 128) return false;
  if (operation.baseCompositionSha256 !== sha256Hex(stableJson(prior))) return false;
  const section = prior.sections.find(value => value.sectionInstanceId.toLowerCase() === operation.sectionInstanceId.toLowerCase());
  const part = prior.parts.find(value => value.id.toLowerCase() === operation.partId.toLowerCase());
  if (!section || !part || operation.firstBar !== section.firstBar || operation.barCount !== section.barCount
      || !section.partIds?.some(id => id.toLowerCase() === part.id.toLowerCase())
      || next.reviewState !== 'review_required' || next.userAccepted !== false
      || prior.userAccepted !== false || prior.rendererExport.status !== 'blocked' || prior.rendererExport.abc !== null
      || next.rendererExport.status !== 'blocked' || next.rendererExport.abc !== null) return false;
  const beforeEvents = new Map(prior.score.events.map(event => [event.eventId.toLowerCase(), event]));
  const ticksPerBar = prior.score.ticksPerBar;
  if (!Number.isSafeInteger(ticksPerBar) || ticksPerBar <= 0) return false;
  const changes = new Map<string, ConnectedSongRhythmEdit['changes'][number]>();
  for (const change of operation.changes) {
    const id = change.eventId.toLowerCase(), event = beforeEvents.get(id);
    if (!/^[0-9a-f-]{36}$/i.test(change.eventId) || changes.has(id) || !event
        || (event.kind !== 'note' && event.kind !== 'rest') || !Number.isInteger(change.beforeStart16th) || !Number.isInteger(change.beforeDuration16ths)
        || !Number.isInteger(change.afterStart16th) || !Number.isInteger(change.afterDuration16ths)
        || event.start16th !== change.beforeStart16th || event.duration16ths !== change.beforeDuration16ths
        || change.beforeStart16th === change.afterStart16th && change.beforeDuration16ths === change.afterDuration16ths
        || change.beforeStart16th < 0 || change.beforeDuration16ths < 1
        || change.beforeStart16th + change.beforeDuration16ths > ticksPerBar
        || change.afterStart16th < 0 || change.afterDuration16ths < 1
        || change.afterStart16th + change.afterDuration16ths > ticksPerBar
        || event.partId.toLowerCase() !== part.id.toLowerCase()
        || event.sectionInstanceId.toLowerCase() !== section.sectionInstanceId.toLowerCase()
        || event.bar < section.firstBar || event.bar >= section.firstBar + section.barCount) return false;
    changes.set(id, change);
  }
  const selectedEvents = prior.score.events
    .filter(event => event.partId.toLowerCase() === part.id.toLowerCase()
      && event.sectionInstanceId.toLowerCase() === section.sectionInstanceId.toLowerCase()
      && event.bar >= section.firstBar && event.bar < section.firstBar + section.barCount)
    .map(event => {
      const change = changes.get(event.eventId.toLowerCase());
      return change ? { ...event, start16th: change.afterStart16th, duration16ths: change.afterDuration16ths } : event;
    })
    .sort((a, b) => a.bar - b.bar || a.start16th - b.start16th || a.eventId.localeCompare(b.eventId));
  for (let index = 0; index < selectedEvents.length; index++) {
    const event = selectedEvents[index];
    if (!Number.isInteger(event.start16th) || !Number.isInteger(event.duration16ths)
        || event.start16th < 0 || event.duration16ths < 1 || event.start16th + event.duration16ths > ticksPerBar) return false;
    const nextEvent = selectedEvents[index + 1];
    if (nextEvent && nextEvent.bar === event.bar && event.start16th + event.duration16ths > nextEvent.start16th) return false;
  }
  const expectedEvents = prior.score.events.map(event => {
    const change = changes.get(event.eventId.toLowerCase());
    return change ? { ...event, start16th: change.afterStart16th, duration16ths: change.afterDuration16ths } : event;
  });
  if (!same(expectedEvents, next.score.events) || !same(prior.score.tracks, next.score.tracks)
      || next.score.editProvenance.length !== prior.score.editProvenance.length + 1
      || !same(prior.score.editProvenance, next.score.editProvenance.slice(0, -1))) return false;
  const receipt = next.score.editProvenance.at(-1);
  if (!receipt || receipt.type !== 'edit_connected_song_rhythm'
      || receipt.requestMessageId.toLowerCase() !== operation.requestMessageId.toLowerCase()
      || receipt.basePlanRevisionId.toLowerCase() !== operation.basePlanRevisionId.toLowerCase()
      || receipt.baseCompositionSha256 !== operation.baseCompositionSha256
      || receipt.sectionInstanceId.toLowerCase() !== operation.sectionInstanceId.toLowerCase()
      || receipt.partId.toLowerCase() !== operation.partId.toLowerCase()
      || receipt.firstBar !== operation.firstBar || receipt.barCount !== operation.barCount
      || receipt.applicationState !== 'proposal' || receipt.proposalId !== null || receipt.appliedPlanRevisionId !== null
      || receipt.authorship !== 'model_assisted' || !same(receipt.changes, operation.changes)
      || !same(receipt.eventIds.map(id => id.toLowerCase()).sort(), [...changes.keys()].sort())) return false;
  if (prior.rendererExport.status !== next.rendererExport.status || prior.rendererExport.abc !== next.rendererExport.abc
      || prior.importReceipt.scoreSha256 !== next.importReceipt.scoreSha256
      || !next.rehearsal.sectionTunes.every(tune => /^[a-f0-9]{64}$/.test(tune.sha256) && !!tune.abc)
      || !/^[a-f0-9]{64}$/.test(next.rehearsal.sha256) || !next.rehearsal.abc) return false;
  const beforeDocument = structuredClone(before) as unknown as Record<string, unknown>;
  const afterDocument = structuredClone(after) as unknown as Record<string, unknown>;
  const stripEditableComposition = (document: Record<string, unknown>) => {
    const composition = document.composition as Record<string, unknown>;
    const score = composition.score as Record<string, unknown>;
    delete score.events; delete score.editProvenance;
    delete composition.rehearsal; delete composition.reviewState;
  };
  stripEditableComposition(beforeDocument); stripEditableComposition(afterDocument);
  return same(beforeDocument, afterDocument);
}

export function conversationProposalIsCovered(item: CoproducerProposal): boolean {
  if (item.operations.length !== 1) return false;
  const op = item.operations[0];
  const before = item.beforeDocument, after = item.afterDocument;
  if (op.type === 'develop_connected_song') {
    const music = op.connectedSong;
    const composition = after.composition;
    if (!before.conversationDraft || before.composition || !composition || composition.schemaVersion !== 2) return false;
    const sourceEvents = music.score.events.map(event => ({
      eventId: event.eventId, voiceId: event.voiceId, bar: event.bar, start16th: event.start16th,
      duration16ths: event.duration16ths, kind: event.kind, midi: event.midi, drumName: event.drumName,
      symbol: event.symbol, voicingMidi: event.voicingMidi, sourceKind: event.sourceKind,
      sourceSequenceId: event.sourceSequenceId, sourcePhraseKey: event.sourcePhraseKey, sourceEventIndex: event.sourceEventIndex
    }));
    const importedEvents = composition.score.events.map(event => ({
      eventId: event.eventId, voiceId: event.voiceId, bar: event.bar, start16th: event.start16th,
      duration16ths: event.duration16ths, kind: event.kind, midi: event.midi, drumName: event.drumName,
      symbol: event.symbol, voicingMidi: event.voicingMidi, sourceKind: event.sourceKind,
      sourceSequenceId: event.sourceSequenceId, sourcePhraseKey: event.sourcePhraseKey, sourceEventIndex: event.sourceEventIndex
    }));
    const importedTracks = composition.score.tracks.map(track => ({ id: track.id, name: track.name, role: track.role }));
    const sourceTracks = music.score.tracks.map(track => ({ id: track.id, name: track.name, role: track.role }));
    const expectedSections = music.sections.map(section => ({
      sequenceId: section.sequenceId, title: section.title, firstBar: section.firstBar, barCount: section.barCount
    }));
    const importedSections = composition?.sections.map(section => ({
      sequenceId: section.sectionInstanceId, title: section.name, firstBar: section.firstBar, barCount: section.barCount
    }));
    const expected = {
      ...before,
      schemaVersion: 2,
      conversationDraft: { ...before.conversationDraft, connectedSong: music },
      composition
    };
    return !!before.conversationDraft && !before.composition && !!composition
      && music.reviewState === 'draft' && music.userAccepted === false
      && composition.schemaVersion === 2 && composition.reviewState === 'draft' && composition.userAccepted === false
      && composition.sourcePlanRevisionId.toLowerCase() === item.baseRevisionId.toLowerCase()
      && composition.sourceIntegrity.planRevisionId.toLowerCase() === item.baseRevisionId.toLowerCase()
      && composition.importReceipt.basePlanRevisionId.toLowerCase() === item.baseRevisionId.toLowerCase()
      && composition.importReceipt.sourceArtifactId === music.id
      && composition.importReceipt.sourceArtifactSha256 === music.contentSha256
      && composition.importReceipt.disposition === 'unaccepted_working_draft'
      && composition.score.format === 'service-road-event-grid-v2'
      && composition.score.events.length === music.score.events.length
      && same(importedEvents, sourceEvents) && same(importedTracks, sourceTracks) && same(importedSections, expectedSections)
      && composition.rehearsal.abc === music.abc.text && composition.rehearsal.sha256 === music.abc.sha256
      && same(composition.rehearsal.sectionTunes.map(tune => ({ sectionInstanceId: tune.sectionInstanceId, abc: tune.abc, sha256: tune.sha256 })),
        music.sections.map(section => ({ sectionInstanceId: section.sequenceId, abc: section.abc.text, sha256: section.abc.sha256 })))
      && composition.rendererExport.status === 'blocked' && composition.rendererExport.abc === null
      && /^[a-f0-9]{64}$/.test(music.contentSha256) && !!music.abc?.text
      && music.sections.length === before.conversationDraft.sequence.length
      && music.sections.every((section,index)=>section.status==='composed' && section.sequenceId===before.conversationDraft!.sequence[index].id && !!section.abc?.text)
      && same(after, expected);
  }
  if (op.type === 'edit_connected_song_pitches') return connectedSongPitchEditIsCovered(item, op);
  if (op.type === 'edit_connected_song_rhythm') return connectedSongRhythmEditIsCovered(item, op);
  if (op.type === 'set_outline') {
    if (before.composition
      || (before.sectionInstances.length > 0 && !before.conversationDraft)
      || before.sectionDefinitions.some(section=>section.status !== 'open' || section.preserveState !== 'open' || section.abc.state !== 'none' || section.lyricsText)) return false;
    const draft = op.draft;
    if (!same(draft.passages, before.conversationDraft?.passages || []) || !same(draft.connectedSong ?? null, before.conversationDraft?.connectedSong ?? null)) return false;
    if (!same(after.conversationDraft,draft) || draft.sequence.length !== after.sectionInstances.length || draft.sectionIdentities.length !== after.sectionDefinitions.length) return false;
    if (!draft.sequence.every((entry,index)=> {
      const instance = after.sectionInstances[index];
      return entry.id === instance.id && entry.sectionId === instance.sectionDefinitionId && entry.order === index+1;
    }) || !draft.sectionIdentities.every(entry=>after.sectionDefinitions.some(section=>section.id === entry.id && section.name === entry.name))) return false;
    const definitions = draft.sectionIdentities.map(identity=>({
      id:identity.id,name:identity.name,kind:identity.role,status:'open',lyricsState:identity.lyricsState,
      musicalNotes:identity.recurringIdeas.length ? `Recurring ideas: ${identity.recurringIdeas.join('; ')}` : '',
      preserveState:'open',abc:{state:'none'},...(draft.style ? {style:draft.style}:{}),
      ...(draft.tempoBpm ? {tempoBpm:draft.tempoBpm}:{}),...(draft.feltPulse ? {feltPulse:draft.feltPulse}:{})
    }));
    const counts = new Map<string,number>();
    const instances = draft.sequence.map(entry=>{
      const occurrence=(counts.get(entry.sectionId) ?? 0)+1; counts.set(entry.sectionId,occurrence);
      return {id:entry.id,sectionDefinitionId:entry.sectionId,order:entry.order,occurrence,treatment:entry.treatment};
    });
    return same(after,{...before,sectionDefinitions:definitions,sectionInstances:instances,conversationDraft:draft});
  }
  if (op.type !== 'create_passage' && op.type !== 'revise_passage') return false;
  if (!before.conversationDraft || !after.conversationDraft || !passageIsInspectable(op.passage)
      || op.sequenceId !== op.passage.sequenceId || !before.sectionInstances.some(section=>section.id === op.sequenceId)) return false;
  const old = before.conversationDraft.passages.find(passage=>passage.sequenceId === op.sequenceId);
  if ((op.type === 'create_passage' && old) || (op.type === 'revise_passage' && !old)) return false;
  if (op.type === 'revise_passage' && op.baseContentSha256 !== old?.contentSha256) return false;
  const expected = old ? before.conversationDraft.passages.map(passage=>passage.sequenceId === op.sequenceId ? op.passage : passage) : [...before.conversationDraft.passages,op.passage];
  return same(after,{...before,conversationDraft:{...before.conversationDraft,passages:expected}});
}

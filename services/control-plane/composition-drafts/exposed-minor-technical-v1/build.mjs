import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSongPlanDocument } from '../../src/song-plan.mjs';
import { stableJson } from '../../src/domain.mjs';

const songId = '85BEE9CC-D5B5-4165-93DA-394C6B3849AD';
const sourceRevisionId = 'BB41C6BC-F2FC-42C8-94B4-EFBC224D85B3';
const origin = resolve(dirname(fileURLToPath(import.meta.url)));
const base = process.env.SERVICE_ROAD_CONTROL_URL || 'http://127.0.0.1:8787';
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const clone = value => structuredClone(value);
const parts = ['electric', 'lead', 'el_harmony', 'bass', 'ac_low', 'ac_mid', 'ac_high', 'ac_inner', 'drums'];
const bars = Object.fromEntries(parts.map(part => [part, Array.from({ length: 128 }, () => [])]));

function add(part, bar, at, duration, pitches, articulation = 'plain') {
  if (bar < 1 || bar > 128 || at < 0 || duration < 1 || at + duration > 16) throw new Error(`Bad bar event ${part} ${bar}:${at}+${duration}`);
  const cell = bars[part][bar - 1];
  const prior = cell.find(item => item.at === at);
  if (prior) {
    prior.pitches = [...new Set([...prior.pitches, ...(Array.isArray(pitches) ? pitches : [pitches])])].sort((a, b) => a - b);
    prior.duration = Math.max(prior.duration, duration);
    if (articulation !== 'plain') prior.articulation += `; ${articulation}`;
  } else {
    cell.push({ at, duration, pitches: Array.isArray(pitches) ? pitches : [pitches], articulation });
  }
}

const power = root => [root, root + 7, root + 12];
function hook(firstBar, { final = false } = {}) {
  const one = firstBar;
  add('electric', one, 0, 2, power(36), 'low-C punch');
  add('electric', one, 4, 2, power(36), 'low-C punch');
  add('lead', one, 8, 2, 77, 'clipped F5 slide start');
  add('lead', one, 10, 2, 75, 'clipped Eb5 slide answer');
  add('electric', one, 12, 2, power(36), 'short low-C pickup');
  add('electric', one, 14, 2, power(36), 'short low-C pickup');
  add('lead', one + 1, 0, 4, 67, 'upward bend begins on G4');
  add('lead', one + 1, 4, 4, 68, 'technical audition approximation: semitone bend target, not source-approved');
  add('electric', one + 1, 8, 4, power(36), final ? 'last answer; sustain through two beats after the strike' : 'drop to low C');
  add('bass', one, 0, 2, 36, 'lock first C punch');
  add('bass', one, 4, 2, 36, 'lock second C punch');
  add('bass', one, 8, 4, 41, 'follow F slide');
  add('bass', one, 12, 4, 39, 'follow Eb slide and pickup');
  add('bass', one + 1, 0, 4, 43, 'G bend support');
  add('bass', one + 1, 4, 4, 43, 'no bass pitch-bend data; G held under draft lead approximation');
  add('bass', one + 1, 8, 4, 36, 'drop to low C');
  if (final) {
    add('electric', one + 1, 12, 4, power(36), 'technical ending variation: one full-band beat is still silent before final strike');
    add('bass', one + 1, 12, 4, 36, 'final C answer');
  }
}

function drumHook(firstBar) {
  const kick = 36, snare = 38, hat = 42, tom = 45;
  [[0,[kick,hat]],[2,[kick,hat]],[4,[snare,hat]],[6,[hat]],[8,[kick,hat]],[10,[hat]],[12,[snare,hat]],[14,[hat]]]
    .forEach(([at, pitches]) => add('drums', firstBar, at, 1, pitches, 'two-bar identity phrase'));
  [[0,[kick,hat]],[2,[hat]],[4,[snare]],[5,[snare]],[8,[tom,kick]],[10,[hat]]]
    .forEach(([at, pitches]) => add('drums', firstBar + 1, at, 1, pitches, 'snare drag and low-tom answer'));
}

function refrain(firstBar) {
  const chords = [power(36), power(34), power(41)];
  const roots = [36,34,41,44];
  for (let bar = 0; bar < 4; bar += 1) {
    const current = firstBar + bar;
    if (bar < 3) add('electric', current, 0, 8, chords[bar], 'broad half-bar chord');
    else {
      add('electric', current, 0, 8, power(44), 'Ab5 power chord');
      add('electric', current, 8, 8, power(43), 'G5 power chord');
    }
    add('bass', current, 0, 8, roots[bar], 'bass follows refrain root');
    add('bass', current, 8, 8, bar === 3 ? 43 : roots[bar], 'bass moves with the second half of the harmony');
    for (const [at, pitch] of [[0,36],[4,38],[8,36],[12,38]]) add('drums', current, at, 1, [pitch,51], 'open ride drive with kick/snare anchors');
  }
  [[0,67,4],[0,70,4],[0,72,8],[1,72,16],[2,75,4],[2,74,4],[2,72,8],[3,72,16]]
    .forEach(([barOffset, midi, duration]) => add('lead', firstBar + barOffset, barOffset === 0 ? (midi === 67 ? 0 : midi === 70 ? 4 : 8) : barOffset === 2 ? (midi === 75 ? 0 : midi === 74 ? 4 : 8) : 0, duration, midi, 'upper refrain answer'));
}

function acousticBar(bar, chordNotes, rootMidi, barInChord) {
  const [low, mid, high, inner, upper, top] = chordNotes;
  const selected = barInChord === 0 ? [low, mid, high, inner] : [low, mid, upper, top];
  const [pickedLow, pickedMid, pickedHigh, pickedInner] = selected;
  add('ac_low', bar, 0, 8, pickedLow, 'steel-string low string; sustain across next attack');
  add('ac_mid', bar, 4, 8, pickedMid, 'picked middle string; overlapping ringing voice');
  add('ac_high', bar, 8, 8, pickedHigh, 'picked high string; overlapping ringing voice');
  add('ac_inner', bar, 12, 4, pickedInner, 'return to inner string; voice-leading choice');
  if (bar >= 25) {
    add('bass', bar, 0, 8, rootMidi, 'bass joins only for final four picked bars');
    add('drums', bar, 4, 1, [45], 'short tom answer between chord attacks');
    add('drums', bar, 12, 1, [38], 'short snare/tom punctuation');
  }
}

function phraseFastA(firstBar) {
  const chordRoots = [36, 43, 34, 36];
  const melody = [[36,43],[55],[58,56,55],[36]];
  const atTimes = [[0,8],[0],[0,8,12],[0]];
  for (let offset = 0; offset < 4; offset += 1) {
    const bar = firstBar + offset;
    add('electric', bar, 0, offset === 2 ? 4 : 8, power(chordRoots[offset]), 'four-bar Fast Movement riff A');
    if (offset === 1) add('electric', bar, 8, 4, power(36), 'short clipped rest before phrase return');
    if (offset === 2) {
      add('electric', bar, 4, 4, power(32), 'Bb-to-Ab turn');
      add('electric', bar, 8, 4, power(31), 'Ab-to-G turn');
    }
    for (let i = 0; i < melody[offset].length; i += 1) add('lead', bar, atTimes[offset][i], 2, melody[offset][i], 'fast riff A contour; source pitches retained, register and rhythm are draft choices');
    if (offset === 2) {
      add('bass', bar, 0, 4, 34, 'Bb in the descending return');
      add('bass', bar, 4, 4, 32, 'Ab in the descending return');
      add('bass', bar, 8, 4, 31, 'G resolves toward the next low-C statement');
    } else {
      add('bass', bar, 0, 4, chordRoots[offset], 'follow guitar accents, not every kick');
      add('bass', bar, 8, 4, offset === 1 ? 43 : chordRoots[offset], 'second-half bass response');
    }
    for (let at = 0; at < 16; at += 2) add('drums', bar, at, 1, at % 4 === 0 ? [36,42] : [42], 'sustained kick/hat drive');
    add('drums', bar, 4, 1, [38], 'snare anchor on beat 2');
    add('drums', bar, 12, 1, [38], 'snare anchor on beat 4');
  }
}

function phraseFastB(firstBar) {
  const roots = [41,43,44,39];
  const line = [[53],[55],[56,63],[63,62,60]];
  const times = [[0],[0],[0,8],[0,4,8]];
  for (let offset = 0; offset < 4; offset += 1) {
    const bar = firstBar + offset;
    add('electric', bar, 0, 8, power(roots[offset]), 'four-bar Fast Movement riff B');
    add('electric', bar, 8, 8, power(offset === 3 ? 36 : roots[offset]), 'open chord answer over continuing rhythm section');
    for (let i = 0; i < line[offset].length; i += 1) add('lead', bar, times[offset][i], 2, line[offset][i], 'rising F-G-Ab and falling Eb-D-C contour');
    add('bass', bar, 0, 8, roots[offset], 'support the chord root');
    add('bass', bar, 8, 8, offset === 3 ? 36 : roots[offset], 'resolve the four-bar movement');
    for (let at = 0; at < 16; at += 2) add('drums', bar, at, 1, at % 4 === 0 ? [36,42] : [42], 'continuous double-kick/hat pulse');
    add('drums', bar, 4, 1, [38], 'snare anchor on beat 2');
    add('drums', bar, 12, 1, [38], 'snare anchor on beat 4');
  }
}

function serializeBar(events) {
  const ordered = [...events].sort((a, b) => a.at - b.at);
  const tokens = [];
  let cursor = 0;
  for (const event of ordered) {
    if (event.at < cursor) throw new Error(`Overlapping symbolic events in a monophonic voice at ${event.at}.`);
    if (event.at > cursor) tokens.push(...restTokens(event.at - cursor));
    const pitches = event.pitches.map(midiToAbc).join('');
    const note = event.pitches.length > 1 ? `[${pitches}]` : pitches;
    const decorated = event.articulation.includes('clipped') || event.articulation.includes('pickup') || event.articulation.includes('choke')
      ? `.${note}` : note;
    tokens.push(`${decorated}${event.duration > 1 ? event.duration : ''}${event.tieToNext ? '-' : ''}`);
    cursor = event.at + event.duration;
  }
  if (cursor < 16) tokens.push(...restTokens(16 - cursor));
  if (cursor > 16) throw new Error(`Overfull symbolic bar: ${cursor}/16.`);
  return tokens.join(' ');
}

function restTokens(duration) {
  const values = [];
  let remaining = duration;
  for (const size of [16,8,4,2,1]) {
    while (remaining >= size) {
      values.push(size === 1 ? 'z' : `z${size}`);
      remaining -= size;
    }
  }
  return values;
}

function midiToAbc(midi) {
  const names = ['C','^C','D','_E','E','F','^F','G','_A','A','_B','B'];
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) throw new Error(`Cannot encode MIDI pitch ${midi} as ABC.`);
  const octave = Math.floor(midi / 12) - 1;
  const letter = names[midi % 12];
  if (octave <= 4) return `${letter}${','.repeat(4 - octave)}`;
  return `${letter.toLowerCase()}${"'".repeat(octave - 5)}`;
}

function makeTune(title, sourceBars, { meter = '4/4', tempo = 144, voices = parts, inlineTempo = true } = {}) {
  const lines = [`X:1`, `T:${title}`, `M:${meter}`, `L:1/16`, `Q:1/4=${tempo}`, `K:C`];
  for (const part of voices) lines.push(`V:${part} name="${part.replaceAll('_',' ')}"`);
  for (const part of voices) {
    const voiceLine = sourceBars.map((sourceBar, index) => {
      const globalBar = sourceBar.globalBar ?? sourceBar;
      const change = inlineTempo ? ({53:168,101:108,109:144}[globalBar] ? `[Q:1/4=${({53:168,101:108,109:144}[globalBar])}] ` : '') : '';
      const raw = sourceBar.data ? sourceBar.data[part] : bars[part][globalBar - 1];
      return `${change}${serializeBar(raw)}${index === sourceBars.length - 1 ? '|]' : '|'}`;
    }).join(' ');
    lines.push(`[V:${part}] ${voiceLine}`);
  }
  return `${lines.join('\n')}\n`;
}

function midiAccidentalPitch(midi) {
  return midiToAbc(midi);
}

function compactNativeTune(title, sourceBars, chordMap) {
  const selectedParts = ['lead', 'bass'];
  const vocalEvents = sourceBars.map(bar => bars.lead[bar.globalBar - 1]);
  const bassEvents = sourceBars.map(bar => bars.bass[bar.globalBar - 1]);
  const lines = [`X:1`, `T:${title}`, `M:4/4`, `L:1/16`, `Q:1/4=144`, `K:C`, `V:Vocal name="Vocal"`, `V:Ins name="Ins"`];
  for (let idx = 0; idx < selectedParts.length; idx += 1) {
    const part = selectedParts[idx];
    const eventBars = part === 'lead' ? vocalEvents : bassEvents;
    const output = eventBars.map((events, barIndex) => {
      const globalBar = sourceBars[barIndex].globalBar;
      const q = ({53:168,101:108,109:144}[globalBar]);
      const tempoField = q ? `[Q:1/4=${q}] ` : '';
      const nativeChord = part === 'lead' ? (chordMap.get(globalBar) || []).map(chord => `"${chord.label}"`).join(' ') : '';
      const contents = serializeBar(events);
      return `${tempoField}${nativeChord}${nativeChord ? ' ' : ''}${contents}${barIndex === sourceBars.length - 1 ? '|]' : '|'}`;
    }).join(' ');
    lines.push(`[V:${part === 'lead' ? 'Vocal' : 'Ins'}] ${output}`);
  }
  return `${lines.join('\n')}\n`;
}

function compose() {
  // Opening: two hook statements, with bass and two drum accents joining the second.
  hook(1); hook(3);
  add('bass', 3, 0, 4, 36, 'bass enters with second hook statement');
  add('bass', 4, 0, 4, 36, 'bass sustains opening root');
  add('drums', 3, 0, 1, [36], 'first of two opening drum accents');
  add('drums', 4, 12, 1, [38], 'second of two opening drum accents');
  for (let first = 5; first <= 15; first += 2) { hook(first); drumHook(first); }

  // Picked passage: four distinct, overlapping string voices; bass and drums enter only at bar 25.
  const acoustic = [
    { first:17, notes:[48,55,60,63,67,72], bass:48 }, { first:19, notes:[48,55,59,63,67,71], bass:48 },
    { first:21, notes:[48,53,60,65,68,72], bass:48 }, { first:23, notes:[47,50,55,59,62,65], bass:47 },
    { first:25, notes:[48,53,60,65,68,72], bass:48 }, { first:27, notes:[47,50,55,59,62,65], bass:47 }
  ];
  for (const chord of acoustic) for (let bar = chord.first; bar < chord.first + 2; bar += 1) acousticBar(bar, chord.notes, chord.bass, bar - chord.first);
  for (let first = 29; first <= 33; first += 4) refrain(first);
  for (let first = 37; first <= 43; first += 2) { hook(first); drumHook(first); }
  drumHook(45); // drummer alone, exactly bars 45-46.

  // Six-bar handoff: drums introduce the burst grid, the held hook bend answers,
  // then electric guitar and bass take the same two four-note groups.
  for (let bar = 47; bar <= 52; bar += 1) {
    for (const firstTick of [0, 8]) {
      for (let offset = 0; offset < 4; offset += 1) {
        const at = firstTick + offset;
        add('drums', bar, at, 1, at % 2 === 0 ? [36,42] : [36], 'four consecutive sixteenth-note kick burst; even ticks carry closed hat');
      }
    }
    add('drums', bar, 4, 1, [38], 'snare anchor on beat 2');
    add('drums', bar, 12, 1, [38], 'snare anchor on beat 4');
    add('drums', bar, 6, 1, [42], 'closed-hat subdivision between anchors');
    add('drums', bar, 14, 1, [42], 'closed-hat subdivision between anchors');
    if (bar === 48) {
      add('lead', bar, 0, 8, 67, 'held G bend answer from hook; G4 is a draft register');
      add('lead', bar, 8, 8, 68, 'semitone approximation of the bend; target unresolved');
    }
    if (bar >= 49) {
      for (const [firstTick, root] of [[0,36],[8,43]]) {
        for (let offset = 0; offset < 4; offset += 1) {
          const at = firstTick + offset;
          add('electric', bar, at, 1, power(root), 'electric guitar joins the same four-note sixteenth burst');
          add('bass', bar, at, 1, root, 'bass joins the matching guitar/drum burst entrance');
        }
      }
    }
  }

  // Fast A x4, B x4 (a second guitar answer only in bars 73-80), A returns x4.
  for (let first = 53; first <= 65; first += 4) phraseFastA(first);
  for (let first = 69; first <= 81; first += 4) phraseFastB(first);
  for (let bar = 73; bar <= 80; bar += 1) {
    const note = [60,62,63,67,70,67,63,60][bar - 73];
    add('el_harmony', bar, 0, 8, note, 'second electric guitar harmonized answer');
  }
  for (let first = 85; first <= 97; first += 4) phraseFastA(first);

  // Heavy turn: four-bar riff x2; hands keep biting at the lower pulse.
  for (let repeat = 0; repeat < 2; repeat += 1) {
    const first = 101 + repeat * 4;
    [36,44,43,36].forEach((root, offset) => {
      const bar = first + offset;
      add('electric', bar, 0, 1, root, 'first low-root sixteenth chug; paired with the next attack');
      add('electric', bar, 1, 1, root, 'second low-root sixteenth chug; opens the sustained power chord');
      add('electric', bar, 2, 14, power(root), 'long power chord after the paired chugs; exact release is a draft choice');
      add('lead', bar, 2, 4, root + 12, 'short riff answer after the paired chugs; register is a draft choice');
      add('bass', bar, 0, 1, root, 'bass/kick answers first chug');
      add('bass', bar, 1, 1, root, 'bass/kick answers second chug');
      add('bass', bar, 2, 14, root, 'hold root beneath the long guitar chord');
      for (const at of [0,1,8,9]) add('drums', bar, at, 1, [36], 'kick answers a paired guitar chug group');
      for (const at of [4,12]) add('drums', bar, at, 1, [38], '108 BPM snare anchor on beat 2 or 4');
      for (const at of [0,2,6,8,10,14]) add('drums', bar, at, 1, [42], 'closed-hat quarter/eighth subdivision under held chord');
    });
  }

  for (let first = 109; first <= 115; first += 2) { hook(first); drumHook(first); }
  for (let first = 117; first <= 121; first += 4) refrain(first);
  hook(125);
  hook(127);
  // Ending: source-wide one-beat silence before final answer; crash is a short symbolic stand-in for a cymbal choke.
  for (const part of parts) bars[part][127] = [];
  add('electric', 128, 4, 4, power(36), 'final low-C attack after one beat of total silence');
  bars.electric[127][0].tieToNext = true;
  add('electric', 128, 8, 8, power(36), 'tied two-beat sustain to the choke');
  add('bass', 128, 4, 4, 36, 'final low-C attack after one beat of total silence');
  bars.bass[127][0].tieToNext = true;
  add('bass', 128, 8, 8, 36, 'tied two-beat sustain to the choke');
  add('drums', 128, 4, 12, [49], 'short crash note marks the written choke; ABCJS cannot model a physical choke gesture');
}

const sectionSpecs = [
  { name:'Opening', bars:4, purpose:'State the complete two-bar low-C hook twice; first guitar alone, then bass and two drum accents.' },
  { name:'Main Hook', bars:12, purpose:'Repeat the complete two-bar hook six times with the two-bar kick/snare/drag/tom identity and the one-beat full-band hole.' },
  { name:'Picked Passage', bars:12, purpose:'Eight bars of exposed steel-string Cm, Cm(maj7), Fm/C, G7/B, followed by four bars of Fm/C and G7/B with bass and short drum answers.' },
  { name:'Instrumental Refrain', bars:8, purpose:'Four-bar C5, Bb5, F5, Ab5-to-G5 phrase twice; upper answer rises G-Bb-C then falls Eb-D-C.' },
  { name:'Main Hook Returns', bars:8, purpose:'Return the exact two-bar main hook four times with its original hole and drum phrase.' },
  { name:'Drums Alone', bars:2, purpose:'The existing two-bar kick/snare drag/tom phrase stands by itself.' },
  { name:'The Rhythm Catches', bars:6, purpose:'A drummer-led subdivision links into four-note sixteenth bursts; bass and guitar join before the faster pulse.' },
  { name:'Fast Movement', bars:48, purpose:'At 168 BPM: four-bar riff A x4, riff B x4 with a harmonized answer only in its middle eight bars, then riff A x4; the band stays in motion.' },
  { name:'Heavy Turn', bars:8, purpose:'At 108 BPM, a complete four-bar C5/Ab5/G5/C5 riff repeats twice with paired chugs and a heavier, hostile weight.' },
  { name:'Final Return', bars:16, purpose:'Eight bars of the exact main hook, followed by eight bars of the instrumental refrain.' },
  { name:'Ending', bars:4, purpose:'Two final hook statements; one full-band beat of silence before the low-C answer, then a two-beat sustain and choke.' }
];

async function main() {
  const response = await fetch(`${base}/v1/songs/${songId}/plan`);
  if (!response.ok) throw new Error(`Plan read failed: ${response.status} ${await response.text()}`);
  const sourceRead = (await response.json()).plan;
  if (sourceRead?.currentRevision?.id?.toLowerCase() !== sourceRevisionId.toLowerCase()) throw new Error('Exposed Minor is no longer at the preserved revision 2; refusing to compose on a stale base.');
  const sourceDoc = clone(sourceRead.currentRevision.document);
  if (sourceDoc.composition) throw new Error('The source revision already contains composition data; refusing to overwrite it.');
  if (sourceDoc.sectionInstances.length !== sectionSpecs.length) throw new Error('Saved Plan no longer has exactly 11 ordered instances.');
  if (sourceDoc.sectionDefinitions.length !== 10) throw new Error('Saved Plan no longer has the expected 10 shared section identities.');

  compose();
  let firstBar = 1;
  const sections = sourceDoc.sectionInstances.slice().sort((a,b) => a.order - b.order).map((instance,index) => {
    const spec = sectionSpecs[index];
    const definition = sourceDoc.sectionDefinitions.find(item => item.id.toLowerCase() === instance.sectionDefinitionId.toLowerCase());
    const occurrenceHeading = instance.lyricsText?.match(/^\[([^\]]+?)\s*-/m)?.[1]?.trim();
    const expectedDefinitionName = spec.name === 'Main Hook Returns' ? 'Main Hook' : spec.name;
    if (!definition || definition.name !== expectedDefinitionName || occurrenceHeading !== spec.name) throw new Error(`Unexpected source section at order ${index + 1}.`);
    const section = {
      sectionInstanceId: instance.id,
      name: spec.name,
      firstBar,
      barCount: spec.bars,
      purpose: spec.purpose,
      roles: spec.name === 'Picked Passage' ? ['steel-string acoustic', 'bass (final four bars)', 'drums (final four bars)']
        : spec.name === 'Drums Alone' ? ['drums']
        : ['Drop C electric guitar', 'bass', 'drums', ...(spec.name === 'Instrumental Refrain' || spec.name === 'Fast Movement' ? ['upper electric answer'] : [])],
      motifIds: []
    };
    firstBar += spec.bars;
    return section;
  });
  if (firstBar !== 129) throw new Error(`Section map totals ${firstBar - 1} bars, expected 128.`);

  const tempoMap = [
    { bar:1, bpm:144, unit:'quarter-note', feltPulse:'steady quarter-note drive; do not infer a half-time interpretation', source:'Saved Plan: 144 BPM sections; source note also says 77-144-BPM, unresolved.' },
    { bar:53, bpm:168, unit:'quarter-note', feltPulse:'sustained faster quarter-note drive; no acoustic reset', source:'Saved Plan: Fast Movement 168 BPM; source note also says 66-168-BPM, unresolved.' },
    { bar:101, bpm:108, unit:'quarter-note', feltPulse:'slower quarter-note pulse with paired sixteenth-note guitar chugs', source:'Saved Plan: Heavy Turn 108 BPM; felt pulse is a separate technical interpretation.' },
    { bar:109, bpm:144, unit:'quarter-note', feltPulse:'return to the opening quarter-note pulse', source:'Saved Plan: Final Return 144 BPM.' }
  ];
  const durationSeconds = { numerator:13000, denominator:63 };
  const semanticFramesAt25Fps = { numerator:325000, denominator:63 };

  const motifs = [
    { id:'main_hook', name:'Main hook · two bars', lengthBars:2, role:'Electric guitar/bass identity; repeated complete phrase', sourceStatus:'source_detail', events:[
      {barOffset:0,start16th:0,duration16ths:2,kind:'note',midi:36,role:'electric guitar and bass',articulation:'low-C punch',sourceStatus:'source_detail'},
      {barOffset:0,start16th:2,duration16ths:2,kind:'rest',role:'full band',articulation:'short hole between low-C punches',sourceStatus:'draft_choice'},
      {barOffset:0,start16th:4,duration16ths:2,kind:'note',midi:36,role:'electric guitar and bass',articulation:'second low-C punch',sourceStatus:'source_detail'},
      {barOffset:0,start16th:8,duration16ths:2,kind:'note',midi:77,role:'electric lead',articulation:'clipped F5 slide start',sourceStatus:'source_detail'},
      {barOffset:0,start16th:10,duration16ths:2,kind:'note',midi:75,role:'electric lead',articulation:'falling Eb5 slide answer',sourceStatus:'source_detail'},
      {barOffset:0,start16th:12,duration16ths:2,kind:'note',midi:36,role:'electric guitar',articulation:'short low-C pickup',sourceStatus:'draft_choice'},
      {barOffset:0,start16th:14,duration16ths:2,kind:'note',midi:36,role:'electric guitar',articulation:'short low-C pickup',sourceStatus:'draft_choice'},
      {barOffset:1,start16th:0,duration16ths:4,kind:'note',midi:67,role:'electric lead',articulation:'upward bend on G4; target unresolved',sourceStatus:'source_detail'},
      {barOffset:1,start16th:4,duration16ths:4,kind:'note',midi:68,role:'symbolic audition approximation',articulation:'semitone pitch step stands in for a bend; not user-approved',sourceStatus:'draft_choice'},
      {barOffset:1,start16th:8,duration16ths:4,kind:'note',midi:36,role:'electric guitar and bass',articulation:'drop to low C',sourceStatus:'source_detail'},
      {barOffset:1,start16th:12,duration16ths:4,kind:'rest',role:'all parts',articulation:'one beat of genuine full-band silence',phraseEnd:true,sourceStatus:'source_detail'}
    ], ending:'The recognizable identity is rhythm + contour + low-C answer + one-beat hole. The bend target is unresolved; its semitone sketch is an explicit technical choice.' },
    { id:'acoustic_progression', name:'Picked acoustic progression · eight bars', lengthBars:8, role:'Steel-string picked chords with overlapping string voices', sourceStatus:'source_detail', events:[
      {barOffset:0,start16th:0,duration16ths:8,kind:'note',midi:48,role:'low string',articulation:'Cm root; exact octave and voicing are draft choices'},
      {barOffset:2,start16th:0,duration16ths:8,kind:'note',midi:48,role:'low string',articulation:'Cm(maj7), source B rubs against C; octave and voicing are draft choices'},
      {barOffset:4,start16th:0,duration16ths:8,kind:'note',midi:48,role:'low string',articulation:'Fm/C pedal; exact octave and voicing are draft choices'},
      {barOffset:6,start16th:0,duration16ths:8,kind:'note',midi:47,role:'low string',articulation:'G7/B pedal; exact octave and voicing are draft choices'}
    ], ending:'The written chord order and two-bar harmonic rhythm are source details; exact six-string voicings and overlap pattern are technical sketch choices.' },
    { id:'refrain_answer', name:'Instrumental refrain · four bars', lengthBars:4, role:'Upper answer over four-bar electric progression', sourceStatus:'source_detail', events:[
      {barOffset:0,start16th:0,duration16ths:4,kind:'note',midi:67,role:'upper electric answer',articulation:'G4, rising contour',sourceStatus:'source_detail'},
      {barOffset:0,start16th:4,duration16ths:4,kind:'note',midi:70,role:'upper electric answer',articulation:'Bb4, rising contour',sourceStatus:'source_detail'},
      {barOffset:0,start16th:8,duration16ths:8,kind:'note',midi:72,role:'upper electric answer',articulation:'C5 held peak; duration is a draft choice',sourceStatus:'source_detail'},
      {barOffset:2,start16th:0,duration16ths:4,kind:'note',midi:75,role:'upper electric answer',articulation:'Eb5, falling answer',sourceStatus:'source_detail'},
      {barOffset:2,start16th:4,duration16ths:4,kind:'note',midi:74,role:'upper electric answer',articulation:'D5',sourceStatus:'source_detail'},
      {barOffset:2,start16th:8,duration16ths:8,kind:'note',midi:72,role:'upper electric answer',articulation:'C5 resolves',sourceStatus:'source_detail'}
    ], ending:'G–Bb–C rises; Eb–D–C falls. The top C continuations and rhythm are technical choices.' },
    { id:'drum_identity', name:'Kick/snare/drag/tom identity · two bars', lengthBars:2, role:'Recurring drum phrase', sourceStatus:'source_detail', events:[
      {barOffset:0,start16th:0,duration16ths:1,kind:'note',midi:36,role:'kick',articulation:'two quick kicks set up the snare',sourceStatus:'draft_choice'},
      {barOffset:0,start16th:4,duration16ths:1,kind:'note',midi:38,role:'snare',articulation:'main snare on beat 2',sourceStatus:'source_detail'},
      {barOffset:0,start16th:12,duration16ths:1,kind:'note',midi:38,role:'snare',articulation:'main snare on beat 4 outside the written hole',sourceStatus:'source_detail'},
      {barOffset:1,start16th:4,duration16ths:2,kind:'note',midi:38,role:'snare',articulation:'quiet two-hit drag',sourceStatus:'source_detail'},
      {barOffset:1,start16th:8,duration16ths:1,kind:'note',midi:45,role:'low tom',articulation:'low-tom answer',sourceStatus:'source_detail'},
      {barOffset:1,start16th:12,duration16ths:4,kind:'rest',role:'all parts',articulation:'the one-beat hook hole also clears the drum kit',sourceStatus:'source_detail'}
    ], ending:'A repeatable phrase sketch, not a claim about the unmeasured Suno recording.' },
    { id:'fast_riff_a', name:'Fast riff A · four bars', lengthBars:4, role:'Fast Movement opening and return', sourceStatus:'source_detail', events:[
      {barOffset:0,start16th:0,duration16ths:4,kind:'note',midi:36,role:'electric rhythm',articulation:'low-C downstroke',sourceStatus:'source_detail'},
      {barOffset:1,start16th:0,duration16ths:4,kind:'note',midi:43,role:'electric rhythm',articulation:'jump to G2',sourceStatus:'source_detail'},
      {barOffset:2,start16th:0,duration16ths:4,kind:'note',midi:46,role:'electric rhythm',articulation:'Bb2 then Ab2 then G2',sourceStatus:'source_detail'},
      {barOffset:3,start16th:0,duration16ths:4,kind:'note',midi:36,role:'electric rhythm',articulation:'clear return to low C',sourceStatus:'source_detail'}
    ], ending:'A four-bar motif repeats intact; short rests are placed as a draft choice inside bar 2.' },
    { id:'fast_riff_b', name:'Fast riff B · four bars', lengthBars:4, role:'Fast Movement contrasting destination', sourceStatus:'source_detail', events:[
      {barOffset:0,start16th:0,duration16ths:4,kind:'note',midi:41,role:'electric rhythm',articulation:'F2 rise',sourceStatus:'source_detail'},
      {barOffset:1,start16th:0,duration16ths:4,kind:'note',midi:43,role:'electric rhythm',articulation:'G2 rise',sourceStatus:'source_detail'},
      {barOffset:2,start16th:0,duration16ths:4,kind:'note',midi:44,role:'electric rhythm',articulation:'Ab2 peak',sourceStatus:'source_detail'},
      {barOffset:3,start16th:0,duration16ths:4,kind:'note',midi:39,role:'electric rhythm',articulation:'fall through Eb-D-C',sourceStatus:'source_detail'}
    ], ending:'A separate rising/falling destination; a second-guitar harmony is confined to the middle eight bars.' },
    { id:'rhythm_catches', name:'Drum burst into band · six bars', lengthBars:6, role:'Drummer-led sixteenth burst; guitar and bass join in the same grid', sourceStatus:'draft_choice', events:[],
      ending:'Bars 47–48 establish the kick bursts with a held G bend answer; bars 49–52 add matching guitar and bass bursts. The exact subdivision is a technical draft choice.' },
    { id:'heavy_turn', name:'Heavy Turn · four bars', lengthBars:4, role:'Lower-pulse heavy riff', sourceStatus:'draft_choice', events:[
      {barOffset:0,start16th:0,duration16ths:1,kind:'note',midi:36,role:'electric rhythm',articulation:'first sixteenth chug on source C pitch class',sourceStatus:'draft_choice'},
      {barOffset:0,start16th:1,duration16ths:1,kind:'note',midi:36,role:'electric rhythm',articulation:'paired second chug before sustained C power chord',sourceStatus:'draft_choice'},
      {barOffset:0,start16th:2,duration16ths:14,kind:'note',midi:36,role:'electric rhythm',articulation:'C5 root sustains; exact register and duration are draft choices',sourceStatus:'draft_choice'},
      {barOffset:1,start16th:0,duration16ths:1,kind:'note',midi:44,role:'electric rhythm',articulation:'first sixteenth chug on source Ab pitch class',sourceStatus:'draft_choice'},
      {barOffset:1,start16th:1,duration16ths:1,kind:'note',midi:44,role:'electric rhythm',articulation:'paired second chug before sustained Ab power chord',sourceStatus:'draft_choice'},
      {barOffset:1,start16th:2,duration16ths:14,kind:'note',midi:44,role:'electric rhythm',articulation:'Ab5 root sustains; exact register and duration are draft choices',sourceStatus:'draft_choice'},
      {barOffset:2,start16th:0,duration16ths:1,kind:'note',midi:43,role:'electric rhythm',articulation:'first sixteenth chug on source G pitch class',sourceStatus:'draft_choice'},
      {barOffset:2,start16th:1,duration16ths:1,kind:'note',midi:43,role:'electric rhythm',articulation:'paired second chug before sustained G power chord',sourceStatus:'draft_choice'},
      {barOffset:2,start16th:2,duration16ths:14,kind:'note',midi:43,role:'electric rhythm',articulation:'G5 holds; slide to C at next barline is a performance cue',sourceStatus:'draft_choice'},
      {barOffset:3,start16th:0,duration16ths:1,kind:'note',midi:36,role:'electric rhythm',articulation:'first sixteenth chug on source C pitch class',sourceStatus:'draft_choice'},
      {barOffset:3,start16th:1,duration16ths:1,kind:'note',midi:36,role:'electric rhythm',articulation:'paired second chug before sustained C power chord',sourceStatus:'draft_choice'},
      {barOffset:3,start16th:2,duration16ths:14,kind:'note',midi:36,role:'electric rhythm',articulation:'C5 resolution; exact register and duration are draft choices',sourceStatus:'draft_choice'}
    ], ending:'The complete riff repeats twice at 108 BPM; it is heavier rather than a new sadder harmony.' }
  ];

  // The source provides motif identity, pitches/contour in places, and section relationships,
  // but it does not give this exact 16th-grid onset/duration/register realization. Keep every
  // event-level realization visibly technical-draft even where its pitch class came from source.
  for (const motif of motifs) {
    for (const event of motif.events) event.sourceStatus = 'draft_choice';
  }

  const placements = [
    ...[1,3].map(first => ({motifId:'main_hook',sectionInstanceId:sections[0].sectionInstanceId,firstBar:first,repetitions:1,exactReturn:first === 3})),
    {motifId:'main_hook',sectionInstanceId:sections[1].sectionInstanceId,firstBar:5,repetitions:6,exactReturn:true},
    {motifId:'acoustic_progression',sectionInstanceId:sections[2].sectionInstanceId,firstBar:17,repetitions:1,exactReturn:false,variation:'Bars 25–28 repeat Fm/C and G7/B while bass and drums enter.'},
    {motifId:'refrain_answer',sectionInstanceId:sections[3].sectionInstanceId,firstBar:29,repetitions:2,exactReturn:true},
    {motifId:'main_hook',sectionInstanceId:sections[4].sectionInstanceId,firstBar:37,repetitions:4,exactReturn:true},
    {motifId:'drum_identity',sectionInstanceId:sections[5].sectionInstanceId,firstBar:45,repetitions:1,exactReturn:true},
    {motifId:'rhythm_catches',sectionInstanceId:sections[6].sectionInstanceId,firstBar:47,repetitions:1,exactReturn:false,variation:'Drums establish the burst in bar 47; the hook bend answers in bar 48; electric guitar and bass join the same grid for bars 49–52.'},
    {motifId:'fast_riff_a',sectionInstanceId:sections[7].sectionInstanceId,firstBar:53,repetitions:4,exactReturn:true},
    {motifId:'fast_riff_b',sectionInstanceId:sections[7].sectionInstanceId,firstBar:69,repetitions:4,exactReturn:true,variation:'Second guitar answers only at bars 73–80.'},
    {motifId:'fast_riff_a',sectionInstanceId:sections[7].sectionInstanceId,firstBar:85,repetitions:4,exactReturn:true},
    {motifId:'heavy_turn',sectionInstanceId:sections[8].sectionInstanceId,firstBar:101,repetitions:2,exactReturn:true},
    {motifId:'main_hook',sectionInstanceId:sections[9].sectionInstanceId,firstBar:109,repetitions:4,exactReturn:true},
    {motifId:'refrain_answer',sectionInstanceId:sections[9].sectionInstanceId,firstBar:117,repetitions:2,exactReturn:true},
    {motifId:'main_hook',sectionInstanceId:sections[10].sectionInstanceId,firstBar:125,repetitions:1,exactReturn:true},
    {motifId:'main_hook',sectionInstanceId:sections[10].sectionInstanceId,firstBar:127,repetitions:1,exactReturn:false,variation:'Final low-C answer after one beat of full-band silence, held and choked.'}
  ];
  sections.forEach(section => section.motifIds = [...new Set(placements.filter(item => item.sectionInstanceId === section.sectionInstanceId).map(item => item.motifId))]);

  const harmony = [];
  function chord(firstBar, barCount, symbol, voicingMidi, bassMidi, role = 'draft six-string voicing') {
    harmony.push({ firstBar, barCount, symbol, voicingMidi, bassMidi, role });
  }
  chord(1,16,'C5',[36,43,48],36,'main hook C pedal; exact power-chord balance remains advisory');
  chord(37,8,'C5',[36,43,48],36,'exact main-hook return is symbolically preserved');
  chord(47,6,'C5',[36,43,48],36,'C pedal beneath a separate, explicitly scored burst transition');
  [[17,'Cm',[48,55,60,63,67,72],48],[19,'Cm(maj7)',[48,55,59,63,67,71],48],[21,'Fm/C',[48,53,60,65,68,72],48],[23,'G7/B',[47,50,55,59,62,65],47],[25,'Fm/C',[48,53,60,65,68,72],48],[27,'G7/B',[47,50,55,59,62,65],47]]
    .forEach(([bar,symbol,voicing,bassNote]) => chord(bar,2,symbol,voicing,bassNote,'source chord and two-bar duration; voicing is a technical choice'));
  for (let baseBar of [29,33,117,121]) {
    chord(baseBar,1,'C5',[36,43,48],36,'source refrain power-chord root; export cannot guarantee fifth-only quality');
    chord(baseBar+1,1,'Bb5',[34,41,46],34,'source refrain power-chord root; export cannot guarantee fifth-only quality');
    chord(baseBar+2,1,'F5',[41,48,53],41,'source refrain power-chord root; export cannot guarantee fifth-only quality');
    chord(baseBar+3,1,'Ab5',[44,51,56],44,'beats 1–2; source says Ab5–G5 within this bar');
    harmony.push({firstBar:baseBar+3,barCount:1,start16th:8,duration16ths:8,symbol:'G5',voicingMidi:[43,50,55],bassMidi:43,role:'beats 3–4; source says Ab5–G5 within this bar'});
  }
  for (const first of [53,57,61,65,85,89,93,97]) {
    chord(first,1,'C5',[36,43,48],36,'fast riff A low-C drive');
    chord(first+1,1,'G5',[43,50,55],43,'riff A jump to G');
    chord(first+2,1,'Bb5',[34,41,46],34,'riff A closing movement, beat 1');
    harmony.push({firstBar:first+2,barCount:1,start16th:4,duration16ths:4,symbol:'Ab5',voicingMidi:[32,39,44],bassMidi:32,role:'riff A closing movement, beat 2'});
    harmony.push({firstBar:first+2,barCount:1,start16th:8,duration16ths:4,symbol:'G5',voicingMidi:[31,38,43],bassMidi:31,role:'riff A closing movement, beat 3'});
    chord(first+3,1,'C5',[36,43,48],36,'riff A returns to C');
  }
  for (const first of [69]) {
    chord(first,1,'F5',[41,48,53],41,'riff B rising start'); chord(first+1,1,'G5',[43,50,55],43,'riff B rising second bar');
    chord(first+2,1,'Ab5',[44,51,56],44,'riff B rise'); chord(first+3,1,'Eb5–D5–C5',[39,46,51],39,'riff B falling answer');
  }
  for (const first of [73,77,81]) {
    chord(first,1,'F5',[41,48,53],41,'riff B repeat'); chord(first+1,1,'G5',[43,50,55],43,'riff B repeat');
    chord(first+2,1,'Ab5',[44,51,56],44,'riff B repeat'); chord(first+3,1,'Eb5–D5–C5',[39,46,51],39,'riff B repeat');
  }
  chord(109,8,'C5',[36,43,48],36,'exact main-hook return inside Final Return');
  for (let repeat = 0; repeat < 2; repeat += 1) [36,44,43,36].forEach((root,offset) => harmony.push({firstBar:101 + repeat*4 + offset,barCount:1,start16th:2,duration16ths:14,symbol:({36:'C5',44:'Ab5',43:'G5'}[root]),voicingMidi:power(root),bassMidi:root,role:'sustained power chord after two scored sixteenth chugs; G5-to-C5 slide remains a performance cue'}));

  // Chord labels may preserve source-described harmony, but this exact bar/grid/voicing
  // realization is still a technical draft choice and has not been approved by the user.
  for (const item of harmony) item.sourceStatus = 'draft_choice';

  function motifTrack(part, firstBar, barCount, includePitch, pitchRole, motifFirstBar = firstBar) {
    const events = [];
    for (let globalBar = firstBar; globalBar < firstBar + barCount; globalBar += 1) {
      for (const event of bars[part][globalBar - 1]) {
        for (const midi of event.pitches.filter(includePitch)) {
          events.push({
            barOffset:globalBar - motifFirstBar,
            start16th:event.at,
            duration16ths:event.duration,
            kind:'note',
            midi,
            role:pitchRole(midi),
            articulation:event.articulation.slice(0, 80),
            sourceStatus:'draft_choice'
          });
        }
      }
    }
    return events;
  }
  motifs.find(item => item.id === 'rhythm_catches').events = [
    ...motifTrack('drums',47,6,midi => midi === 36 || midi === 38,midi => midi === 36 ? 'kick' : 'snare'),
    ...motifTrack('lead',47,6,() => true,() => 'upper electric bend'),
    ...motifTrack('electric',49,4,(midi,index,pitches) => midi === pitches[0],() => 'electric burst root',47),
    ...motifTrack('bass',49,4,() => true,() => 'bass burst',47)
  ].sort((a,b) => a.barOffset - b.barOffset || a.start16th - b.start16th || a.role.localeCompare(b.role));

  const sectionBars = sections.flatMap(section => Array.from({length:section.barCount},(_,offset)=>({globalBar:section.firstBar+offset})));
  const fullAbc = makeTune('Exposed Minor · full composition sketch', sectionBars);
  const sectionTunes = sections.map(section => {
    const range = Array.from({length:section.barCount},(_,offset)=>({globalBar:section.firstBar+offset}));
    const abc = makeTune(`Exposed Minor · ${section.name}`, range, { tempo: tempoMap.find(item => item.bar <= section.firstBar && (!tempoMap[tempoMap.indexOf(item)+1] || tempoMap[tempoMap.indexOf(item)+1].bar > section.firstBar)).bpm });
    return {sectionInstanceId:section.sectionInstanceId,abc,sha256:sha256(abc)};
  });
  const transitionRange = Array.from({length:20},(_,offset)=>({globalBar:17+offset}));
  const transitionAbc = makeTune('Exposed Minor · picked passage into electric refrain',transitionRange);
  const transitions = [{id:'picked_to_refrain',label:'Picked Passage → Instrumental Refrain',firstBar:17,barCount:20,abc:transitionAbc,sha256:sha256(transitionAbc)}];
  const nativeChordMap = new Map();
  for (const item of harmony) {
    const labels = nativeChordMap.get(item.firstBar) || [];
    labels.push({at:item.start16th || 0,label:item.symbol.replaceAll('–','/')});
    nativeChordMap.set(item.firstBar, labels);
  }
  for (const labels of nativeChordMap.values()) labels.sort((a,b)=>a.at-b.at);
  const rendererAbc = compactNativeTune('Exposed Minor · YuE2 two-voice candidate',sectionBars,nativeChordMap);
  const sourceCanonical = stableJson(sourceDoc);
  const adaptedStyle = 'Instrumental C-minor groove/thrash. Drop C clipped hook with its one-beat stop; exposed steel-string picked Cm–Cm(maj7)–Fm/C–G7/B passage, electric refrain, rising fast movement, heavier C turn, exact hook return and deliberate low-C ending. Keep a steady aggressive pulse; no vocals.';
  const composition = {
    schemaVersion:1,
    reviewState:'review_required',
    sourcePlanRevisionId:sourceRevisionId,
    sourceIntegrity:{planRevisionId:sourceRevisionId,canonicalDocumentSha256:sha256(sourceCanonical)},
    key:'C minor · technical sketch',
    meter:{numerator:4,denominator:4,unit:'quarter-note'},
    barCount:128,
    durationSeconds,
    semanticFramesAt25Fps,
    tempoMap,
    sections,
    motifs,
    placements,
    harmony,
    roles:[
      {name:'Drop C electric rhythm guitar',behavior:'Low-C punches; clipped F5–Eb5 hook slide; fast riff A/B; paired sixteenth chugs into long C5/Ab5/G5 chords; final low-C hold.',state:'composed'},
      {name:'Upper electric answer',behavior:'Main-hook bend approximation and G–Bb–C / Eb–D–C refrain answer; exact bend pitch target stays unresolved.',state:'composed'},
      {name:'Steel-string acoustic',behavior:'Four staggered string voices sound overlapping Cm, Cm(maj7), Fm/C and G7/B voicings for eight bars, then repeat the last two chords while the rhythm section enters.',state:'composed'},
      {name:'Bass',behavior:'Moves with hook roots, supports acoustic final four bars, and follows phrase accents rather than every fast kick.',state:'composed'},
      {name:'Drums',behavior:'Recurring two-bar kick/snare/drag/tom identity; alone for two bars; opens the two four-note sixteenth kick bursts with beat-2/4 snare anchors before guitar and bass join.',state:'composed'},
      {name:'Performance tone and recorded texture',behavior:'Marshall/JCM800 direction, pick crack, coarse mids, bass grit, room/cymbal character and exact guitar tone remain for YuE2/audio performance and human review.',state:'advisory'},
      {name:'Bends, slides, choke and expressive microtiming',behavior:'Pitch bends, continuous slides, cymbal choke, note decay, swing/human timing and precise articulation are not fully encoded by the native two-voice candidate.',state:'advisory'},
      {name:'Final arrangement mix and balances',behavior:'Instrument levels, panning, stereo width, automation and sample placement remain outside the symbolic score.',state:'deferred'}
    ],
    rehearsal:{format:'abcjs-composition-sketch',abc:fullAbc,sha256:sha256(fullAbc),sectionTunes,transitions,barCount:128,ticksPerBar:16,label:'Composition sketch: timing, notes, and relationships; not final guitar tone.'},
    rendererExport:{
      status:'blocked',
      dialect:'YuE2 v0.8.1 documented Vocal/Ins two-voice ABC candidate; not yet validated through the exact custom renderer path',
      abc:rendererAbc,
      adaptedStyle,
      adaptedLyrics:'[Instrumental]',
      limitations:[
        'General composition sketch is eight musical roles/voices; YuE2 candidate has only two monophonic Vocal/Ins conditioning lines and chord labels.',
        'Power-chord fifth-only voicing is not guaranteed by the native chord labels; exact acoustic six-string voicings and independent instrument entrances are not fully represented.',
        'The ABC candidate uses standard inline tempo changes, but the pinned v0.8.1 custom runtime has not been qualified for this 128-bar score or tempo-map interpretation.',
        'Bends, continuous slides, note chokes, exact dynamics, bass/drum separation, multivoice strumming, hard-locked recurrence and played-section boundaries are advisory rather than enforced performance constraints.',
        'The Commit UI defaults semantic_max_tokens to 2,048 frames (81.92 sec) and currently enforces 2,048 as its application-level maximum. The control-plane request validator accepts up to 32,768 frames (1,310.72 sec), but that larger API bound is not evidence of T4 capacity. This score needs 5,159 frames (206.35 sec); its T4 completion, stop behavior, and transport remain unqualified.',
        'The excerpt must be chosen from this composition range; appending a chorus tag and truncating at 448/2,048 is not an acceptable audition.'
      ],
      stylePolicy:`Service Road policy blocks compiled style above 1,000 UTF-16 code units; the pinned v0.8.1 parser requires non-empty style but has no 1,000-unit cap. This adaptation is ${adaptedStyle.length} code units; source text is unchanged.`,
      frameBudget:{exactFramesNumerator:325000,exactFramesDenominator:63,roundedFrames:5159,currentUiDefaultFrames:2048,currentUiDefaultSeconds:81.92,controlPlaneMaxFrames:32768,controlPlaneMaxSeconds:1310.72,upstreamV081DefaultFrames:9000,upstreamV081DefaultSeconds:360}
    },
    provenance:[
      {kind:'saved_plan',source:`Plan ${sourceRead.songPlanId} · revision 2 · ${sourceRevisionId}`,observation:'The exact original notes and all 11 occurrence lyric/treatment strings remain unchanged; the section-level bars below follow those saved strings.',musicalRole:'Primary Exposed Minor intent and arrangement source.',confidence:'high',relevance:'Defines hook, picked passage, refrain, drum identity, fast A/B/A movement, heavy turn, return, and ending.'},
      {kind:'saved_plan_wording',source:'Original notes field in the immutable source revision',observation:'The source says “77-144-BPM” and “66-168-BPM”. The saved section definitions and occurrences separately assign 144, 168 and 108 BPM.',musicalRole:'Tempo interpretation boundary.',confidence:'high',relevance:'The fixed section-tempo map is used only as a technical duration calculation; the unusual source strings are retained and unresolved.'},
      {kind:'user_correction',source:'User supplied Composition Integration brief · section 6, Musical requirements',observation:'A memorable riff includes rhythm, contour, articulation and ending; picked accompaniment needs whole chord voicings with deliberate overlap; the band must remain connected through the fast movement.',musicalRole:'Composition checks beyond section labels.',confidence:'high',relevance:'Drives full motif repetition, the string-voice acoustic sketch and A/B/A arrangement.'},
      {kind:'local_notation_study',source:'Local One / The Day That Never Comes studies; A New Level notation found in Desktop/All Desktop Contents/Tab Database',observation:'Prior reference studies supply contextual arrangement techniques only; they are not Exposed Minor source and do not establish recorded tone or full-band behavior.',musicalRole:'Reference context, not a note-for-note import.',confidence:'medium',relevance:'Avoids turning unrelated reference notation into Exposed Minor facts.'},
      {kind:'measured_source_audio',source:'Saved Suno output report: 3:12',observation:'Duration is reported as 192 seconds, but no frame-alignment or full 128-bar adherence measurement is established.',musicalRole:'Comparison duration context.',confidence:'medium',relevance:'A longer source file alone does not prove the written arrangement was played.'},
      {kind:'technical_draft_choice',source:'This revision’s ABC/MIDI rehearsal grid',observation:'The source pitch classes, contour and section relationships are kept distinct from draft register, onset, duration, voicing, bend approximation, burst subdivisions and heavy-turn chug pattern; these event-level timing/register choices are not note-for-note Suno transcription.',musicalRole:'Creates an auditionable composition without changing source wording.',confidence:'high',relevance:'No item in this row is Rylee’s taste or musical approval.'},
      {kind:'external_runtime_check',source:'Pinned custom renderer source v0.8.1, current Service Road UI/control-plane validation, and audio.cpp YuE2 v0.8.2 documentation/PR references',observation:'The documented YuE2 ABC path is two melody lines plus chord labels; the 1,000 UTF-16-unit style rule is Service Road policy; the Commit UI defaults to and enforces a 2,048-frame maximum, the control-plane request validator accepts up to 32,768 frames, and v0.8.1 has a 9,000-frame fallback default. These are application/parser bounds, not T4 completion proof. Staged export and long-song tiling are not integrated or T4-qualified.',musicalRole:'Capability/loss boundary.',confidence:'high',relevance:'Blocks renderer export and long-form Commit until exact dialect, frame capacity and synchronous transport are qualified.'}
    ]
  };

  const document = clone(sourceDoc);
  document.schemaVersion = 2;
  document.composition = composition;
  const validated = validateSongPlanDocument(document);
  const revisionInput = {
    baseRevisionId:sourceRevisionId,
    document:validated,
    origin:'user_edit',
    summary:'Add a technical 128-bar composition draft and local symbolic audition; source wording is unchanged and human review is required.'
  };
  const canonicalOriginal = `${sourceCanonical}`;
  const output = {
    sourceRevisionId,
    sourceCanonicalSha256:sha256(canonicalOriginal),
    sourceDocument:sourceCanonical,
    revisionInput,
    fullRehearsalAbc:fullAbc,
    nativeCandidateAbc:rendererAbc,
    compositionSha256:sha256(stableJson(JSON.parse(JSON.stringify(composition)))),
    sourceIntentHash:sha256(sourceDoc.notes + '\n' + sourceDoc.sectionInstances.map(item => item.lyricsText || '').join('\n\n')),
    generationWasNotRequested:true,
    commitWasNotCreated:true
  };
  await mkdir(origin,{recursive:true});
  await Promise.all([
    writeFile(resolve(origin,'source-plan-revision-2.canonical.json'),sourceCanonical,'utf8'),
    writeFile(resolve(origin,'composition-document.json'),`${JSON.stringify(composition,null,2)}\n`,'utf8'),
    writeFile(resolve(origin,'exposed-minor-rehearsal.abc'),fullAbc,'utf8'),
    writeFile(resolve(origin,'exposed-minor-yue2-candidate.abc'),rendererAbc,'utf8'),
    writeFile(resolve(origin,'revision-3-input.json'),`${JSON.stringify(revisionInput,null,2)}\n`,'utf8'),
    writeFile(resolve(origin,'artifact-manifest.json'),`${JSON.stringify(output,null,2)}\n`,'utf8')
  ]);
  console.log(JSON.stringify({
    sourceRevisionId,
    sourceCanonicalSha256:output.sourceCanonicalSha256,
    sourceIntentHash:output.sourceIntentHash,
    bars:sections.reduce((sum,item)=>sum+item.barCount,0),
    sectionRanges:sections.map(({name,firstBar,barCount})=>({name,firstBar,lastBar:firstBar+barCount-1,barCount})),
    durationSeconds:'13000/63 = 206.349206349…',
    semanticFramesAt25Fps:'325000/63 = 5158.730158…; rounded budget 5159',
    rehearsalAbcSha256:sha256(fullAbc),
    rehearsalAbcCharacters:fullAbc.length,
    rendererCandidateSha256:sha256(rendererAbc),
    rendererCandidateCharacters:rendererAbc.length,
    adaptedStyleCharacters:composition.rendererExport.adaptedStyle.length,
    compositionSha256:output.compositionSha256,
    revisionInputPath:resolve(origin,'revision-3-input.json')
  },null,2));
}

await main();

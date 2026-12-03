const forms = Object.freeze({
  verse_chorus: [
    [
      ['Intro', 4], ['Verse 1', 8], ['Pre-chorus', 4], ['Chorus 1', 8],
      ['Verse 2', 8], ['Pre-chorus 2', 4], ['Chorus 2', 8], ['Bridge', 8],
      ['Final chorus', 8], ['Outro', 4]
    ],
    [
      ['Intro', 4], ['Verse 1', 12], ['Chorus 1', 8], ['Verse 2', 12],
      ['Chorus 2', 8], ['Instrumental break', 8], ['Bridge', 8],
      ['Final chorus', 8], ['Outro', 4]
    ]
  ],
  punk: [
    [
      ['Count-in', 2], ['Verse 1', 8], ['Chorus 1', 8], ['Verse 2', 8],
      ['Chorus 2', 8], ['Breakdown', 4], ['Final chorus', 8], ['Stop ending', 2]
    ],
    [
      ['Intro', 4], ['Verse 1', 8], ['Verse 2', 8], ['Chorus 1', 8],
      ['Instrumental burst', 4], ['Verse 3', 8], ['Final chorus', 8], ['Outro', 4]
    ]
  ],
  hip_hop: [
    [
      ['Intro', 4], ['Verse 1', 16], ['Hook 1', 8], ['Verse 2', 16],
      ['Hook 2', 8], ['Bridge', 8], ['Final hook', 8], ['Outro', 4]
    ],
    [
      ['Intro', 4], ['Verse 1', 16], ['Hook 1', 8], ['Verse 2', 16],
      ['Beat break', 8], ['Verse 3', 8], ['Final hook', 8], ['Outro', 4]
    ]
  ],
  club: [
    [
      ['DJ intro', 8], ['Build 1', 8], ['Drop 1', 16], ['Breakdown', 8],
      ['Build 2', 8], ['Drop 2', 16], ['DJ outro', 8]
    ],
    [
      ['Intro', 8], ['Groove A', 16], ['Build', 8], ['Drop', 16],
      ['Breakdown', 8], ['Final drop', 16], ['Outro', 8]
    ]
  ],
  jazz: [
    [
      ['Intro', 4], ['Head', 16], ['Solo chorus 1', 16], ['Solo chorus 2', 16],
      ['Head reprise', 16], ['Coda', 4]
    ],
    [
      ['Intro', 4], ['Head A', 8], ['Solo A', 16], ['Bridge', 8],
      ['Solo B', 16], ['Head reprise', 8], ['Coda', 4]
    ]
  ],
  blues: [
    [
      ['Intro', 4], ['Verse 1', 12], ['Turnaround', 4], ['Verse 2', 12],
      ['Instrumental chorus', 12], ['Final verse', 12], ['Tag and ending', 4]
    ],
    [
      ['Intro', 4], ['Verse 1', 12], ['Verse 2', 12], ['Solo chorus', 12],
      ['Verse 3', 12], ['Final turnaround', 4]
    ]
  ],
  roots: [
    [
      ['Intro', 4], ['Verse 1', 8], ['Refrain 1', 8], ['Verse 2', 8],
      ['Refrain 2', 8], ['Instrumental passage', 8], ['Final refrain', 8], ['Outro', 4]
    ],
    [
      ['Intro', 4], ['Verse 1', 12], ['Refrain 1', 8], ['Verse 2', 12],
      ['Refrain 2', 8], ['Bridge', 8], ['Final refrain', 8], ['Outro', 4]
    ]
  ],
  reggae: [
    [
      ['Intro', 4], ['Verse 1', 8], ['Chorus 1', 8], ['Verse 2', 8],
      ['Chorus 2', 8], ['Dub break', 8], ['Final chorus', 8], ['Outro', 4]
    ],
    [
      ['Intro', 4], ['Verse 1', 12], ['Refrain 1', 8], ['Verse 2', 12],
      ['Refrain 2', 8], ['Instrumental dub passage', 8], ['Final refrain', 8], ['Outro', 4]
    ]
  ],
  ambient: [
    [
      ['Opening texture', 8], ['Theme A', 16], ['Drift', 16],
      ['Lift', 8], ['Theme A reprise', 16], ['Coda', 8]
    ],
    [
      ['Opening texture', 8], ['Theme A', 16], ['Counter-theme', 16],
      ['Transition', 8], ['Theme B', 16], ['Resolved coda', 8]
    ]
  ],
  orchestral: [
    [
      ['Opening', 8], ['Theme A', 16], ['Theme B', 12],
      ['Development', 16], ['Reprise', 16], ['Coda', 8]
    ],
    [
      ['Prelude', 8], ['Theme A', 16], ['Interlude', 8],
      ['Theme B', 16], ['Development', 16], ['Reprise and coda', 12]
    ]
  ],
  salsa: [
    [
      ['Intro', 4], ['Verse', 8], ['Coro 1', 8], ['Montuno', 16],
      ['Mambo break', 8], ['Coro 2', 8], ['Coda', 4]
    ],
    [
      ['Intro', 4], ['Verse 1', 8], ['Coro 1', 8], ['Verse 2', 8],
      ['Montuno', 16], ['Instrumental mambo', 8], ['Final coro and coda', 8]
    ]
  ],
  gospel: [
    [
      ['Intro', 4], ['Verse 1', 8], ['Refrain 1', 8], ['Verse 2', 8],
      ['Refrain 2', 8], ['Bridge', 8], ['Vamp', 8], ['Final refrain', 8], ['Close', 4]
    ],
    [
      ['Intro', 4], ['Verse', 8], ['Refrain', 8], ['Choir response', 8],
      ['Bridge', 8], ['Vamp and build', 12], ['Final refrain', 8], ['Close', 4]
    ]
  ]
});

const legacyNamedStyles = [
  { id: 'pop', name: 'Pop', family: 'Pop', form: 'verse_chorus', cues: ['A concise, memorable melodic hook anchors the chorus.', 'Verses and chorus have distinct melodic and harmonic functions.', 'The arrangement creates lift through planned contrast, not a volume-only increase.'], groove: 'steady contemporary backbeat with a clearly stated bass pulse', parts: ['lead vocal', 'melodic bass', 'drum kit', 'piano or synth', 'supporting guitar'], harmony: 'diatonic center with one purposeful color chord and a clear cadence', variants: [
    { title: 'Signal in the Kitchen Light', premise: 'Two people reconnect after an ordinary week through a small late-night conversation.', bpm: 112, meter: '4/4', key: 'D major', lyric: 'Write complete, original conversational lyrics with a short title phrase as the chorus hook.', ending: 'Resolve the final hook, then end with a two-bar instrumental answer; no fade.' },
    { title: 'The Last Bus Home', premise: 'A narrator chooses a new direction after missing the last bus and walking through a familiar city.', bpm: 96, meter: '6/8', key: 'G major', lyric: 'Write complete, original lyrics with a rising refrain and a changed final line.', ending: 'Give the final refrain a clear harmonic resolution and a short acoustic tail.' }
  ] },
  { id: 'synth-pop', name: 'Synth-pop', family: 'Pop', form: 'verse_chorus', cues: ['Synth bass and sequenced or pulsing synth parts carry identifiable musical roles.', 'The rhythm remains song-shaped rather than becoming a featureless loop.', 'A melodic synth counterline supports the vocal hook without masking it.'], groove: 'even electronic pulse with a firm kick and deliberately placed snare', parts: ['lead vocal', 'synth bass', 'drum machine', 'pulsing pad', 'bright arpeggiated synth'], harmony: 'repeating chord cycle with a clear pre-chorus lift and chorus landing', variants: [
    { title: 'Glass Elevator', premise: 'A night-shift worker rides the elevator after the building empties and imagines leaving town.', bpm: 118, meter: '4/4', key: 'A minor', lyric: 'Write complete, original lyrics with crisp syllables in the verse and open vowels in the chorus.', ending: 'Let the final synth motif answer the last lyric, then resolve cleanly.' },
    { title: 'Tomorrow on the Dial', premise: 'A radio signal from a future version of the narrator offers hope without explaining how it arrived.', bpm: 104, meter: '4/4', key: 'C major', lyric: 'Write complete, original lyrics; keep the premise understandable and the hook singable.', ending: 'Strip to voice and pad for the last line, then close on the tonic.' }
  ] },
  { id: 'dream-pop', name: 'Dream pop', family: 'Pop', form: 'ambient', cues: ['Soft-edged, sustained textures surround a defined melody rather than replacing it.', 'Harmonic changes unfold slowly and preserve emotional continuity.', 'The dynamics swell and recede without losing the song\'s section map.'], groove: 'slow, restrained pulse with spacious drum placement', parts: ['lead vocal', 'sustained electric guitar', 'soft bass', 'restrained drums', 'diffuse keyboard pad'], harmony: 'slow chord motion with suspended tones and a resolved final center', variants: [
    { title: 'Blue Hour Window', premise: 'A person watches the last light move across an empty apartment before handing over the keys.', bpm: 78, meter: '4/4', key: 'E minor', lyric: 'Write complete, original spare lyrics with imagery that develops across the verses.', ending: 'Close the vocal story before a brief, harmonically resolved instrumental coda.' },
    { title: 'The Quiet Between Stations', premise: 'Two friends keep missing each other on a train line but leave small notes at the same station.', bpm: 84, meter: '6/8', key: 'B minor', lyric: 'Write complete, original lyrics with a flowing meter and a refrain that changes meaning on reprise.', ending: 'Return to the opening texture and end on a held, consonant chord.' }
  ] },
  { id: 'classic-rock', name: 'Classic rock', family: 'Rock', form: 'verse_chorus', cues: ['A memorable electric-guitar riff shapes the song identity.', 'Bass and drums lock to a human, band-played backbeat.', 'Lead guitar fills answer vocals and do not crowd every phrase.'], groove: 'mid-tempo rock backbeat with a strong bass-and-kick relationship', parts: ['lead vocal', 'rhythm guitar', 'lead guitar', 'electric bass', 'acoustic drum kit'], harmony: 'rooted major/minor changes with a clear riff-to-chorus contrast', variants: [
    { title: 'County Line at Dawn', premise: 'A driver leaves a declining factory town before sunrise and decides to call home.', bpm: 108, meter: '4/4', key: 'A major', lyric: 'Write complete, original narrative lyrics with a memorable chorus line and no borrowed phrases.', ending: 'Bring back the opening riff under the final line and finish with a band stop.' },
    { title: 'A Room Above the Bar', premise: 'A touring musician reflects on a friendship while packing after the last show of a small tour.', bpm: 92, meter: '12/8', key: 'E minor', lyric: 'Write complete, original lyrics with a restrained first verse and a fuller second refrain.', ending: 'End on a held guitar-and-vocal cadence, not an unresolved fade.' }
  ] },
  { id: 'alternative-rock', name: 'Alternative rock', family: 'Rock', form: 'verse_chorus', cues: ['The guitar texture has a specific role and dynamic arc rather than generic distortion.', 'Melody and harmony balance tension with a distinct refrain.', 'Section changes use arrangement contrast, not only louder drums.'], groove: 'rock backbeat with a slightly asymmetrical or syncopated guitar figure', parts: ['lead vocal', 'textural electric guitar', 'bass', 'drums', 'secondary guitar or keys'], harmony: 'minor-centered verse with a contrasting chorus color and purposeful return', variants: [
    { title: 'Paper Map Weather', premise: 'A couple follows a paper map during a storm after their phones stop working.', bpm: 126, meter: '4/4', key: 'F sharp minor', lyric: 'Write complete, original lyrics that keep the physical journey and relationship arc connected.', ending: 'Resolve the final chorus with a descending guitar figure and firm final hit.' },
    { title: 'Borrowed Hallway', premise: 'A student leaves a shared apartment and finds an old note from the previous tenant.', bpm: 88, meter: '4/4', key: 'C minor', lyric: 'Write complete, original lyrics with a quieter verse and a sharply defined refrain.', ending: 'Reduce to one guitar texture for the last line, then land on the home chord.' }
  ] },
  { id: 'indie-rock', name: 'Indie rock', family: 'Rock', form: 'verse_chorus', cues: ['The arrangement sounds like distinct band parts with room and personality.', 'A compact motif or guitar pattern recurs with development.', 'Vocal melody remains characterful and intelligible over the ensemble.'], groove: 'lively but unforced backbeat with a repeating bass motif', parts: ['lead vocal', 'electric guitar', 'second guitar or keys', 'bass', 'drums'], harmony: 'simple chord plan with one memorable melodic or harmonic turn', variants: [
    { title: 'Streetlight Inventory', premise: 'Friends count streetlights on a walk home after deciding to close a long-running club.', bpm: 132, meter: '4/4', key: 'G major', lyric: 'Write complete, original lyrics with concrete details, conversational verses, and an earned refrain.', ending: 'Finish with a short full-band tag that recalls the opening guitar motif.' },
    { title: 'The Garden Shop Closes', premise: 'A sibling helps clear a small family garden shop and keeps one plant as a reminder.', bpm: 102, meter: '3/4', key: 'D major', lyric: 'Write complete, original lyrics with a lilting line shape and restrained sentiment.', ending: 'Resolve gently after the final refrain; do not extend into an unrelated solo.' }
  ] },
  { id: 'hard-rock', name: 'Hard rock', family: 'Rock', form: 'verse_chorus', cues: ['A muscular guitar riff and bass foundation lead the arrangement.', 'Drums articulate section transitions and support, rather than flatten, the groove.', 'Chorus impact comes from the hook and voicing as well as level.'], groove: 'strong, mid-tempo kick/snare pocket with riff-linked accents', parts: ['lead vocal', 'distorted rhythm guitar', 'lead guitar', 'electric bass', 'drums'], harmony: 'riff-centered minor or modal movement with a clear chorus payoff', variants: [
    { title: 'Concrete Thunder', premise: 'A crew finishes a dangerous overnight repair before a bridge reopens at dawn.', bpm: 116, meter: '4/4', key: 'E minor', lyric: 'Write complete, original direct lyrics with a forceful refrain and no violent glorification.', ending: 'End with a coordinated riff stop and one decisive final chord.' },
    { title: 'No More Borrowed Time', premise: 'A narrator stops postponing an honest conversation with a longtime friend.', bpm: 98, meter: '4/4', key: 'C minor', lyric: 'Write complete, original lyrics that move from avoidance to accountability.', ending: 'Resolve through a final chorus variation and a short guitar cadence.' }
  ] },
  { id: 'groove-metal', name: 'Groove metal', family: 'Metal', form: 'verse_chorus', cues: ['Riff syncopation and rests define the pocket; speed alone is not the groove.', 'Bass reinforces the low-register guitar figure while drums articulate its subdivisions.', 'The vocal line has intentional rhythmic placement and room in the riff.'], groove: 'heavy half-time or loping syncopation with clearly placed accents', parts: ['lead vocal', 'low-tuned rhythm guitar', 'lead guitar', 'bass', 'drums'], harmony: 'minor or modal center with riff-led harmonic rhythm and controlled chromatic color', variants: [
    { title: 'Breakwater Shift', premise: 'A night crew keeps a coastal floodgate operational while a storm pushes water against the barrier.', bpm: 102, meter: '4/4', key: 'C minor', lyric: 'Write complete, original lyrics about pressure, coordination, and endurance; keep syllables locked to the riff.', ending: 'Return to the main groove for a final instrumental hit and full stop.' },
    { title: 'Weight of the Ledger', premise: 'A warehouse worker confronts a manager about unsafe practices and organizes coworkers to demand repair.', bpm: 88, meter: '4/4', key: 'D minor', lyric: 'Write complete, original socially grounded lyrics; use a restrained verse and forceful refrain.', ending: 'Resolve with a repeated riff tag that stops decisively.' }
  ] },
  { id: 'doom-metal', name: 'Doom metal', family: 'Metal', form: 'ambient', cues: ['Slow riff changes carry the form; sustained notes have deliberate harmonic purpose.', 'The tempo feels heavy through spacing and weight, not just a slow number.', 'The long-form build has a clear destination and intentional cadence.'], groove: 'slow, spacious pulse with weighty kick and measured cymbal use', parts: ['lead vocal', 'down-tuned guitar', 'bass', 'slow heavy drums', 'optional organ or drone'], harmony: 'dark modal center, sustained intervals, and a final resolution or deliberate written suspension', variants: [
    { title: 'Salt on the Bell', premise: 'A lighthouse keeper maintains the lamp through a winter blackout and considers leaving the coast.', bpm: 62, meter: '4/4', key: 'C minor', lyric: 'Write complete, original lyrics with long vowels, restrained imagery, and a final-line turn.', ending: 'Develop the opening riff into a slower coda and end with a clear, intentional tonic.' },
    { title: 'Stone Orchard', premise: 'A town abandons an old orchard after a drought, while one resident keeps watering a single tree.', bpm: 56, meter: '6/8', key: 'F minor', lyric: 'Write complete, original lyrics with a measured 6/8 cadence and no rushed syllables.', ending: 'Let the final theme resolve after the last lyric; do not stop mid-phrase.' }
  ] },
  { id: 'thrash-metal', name: 'Thrash metal', family: 'Metal', form: 'punk', cues: ['Fast, precise riff changes and subdivisions remain countable and section-aware.', 'Drums and bass articulate transitions rather than becoming undifferentiated speed.', 'Vocal phrasing fits the bar grid and leaves space for instrumental passages.'], groove: 'fast, tight subdivisions with clear accents, stops, and returns', parts: ['lead vocal', 'fast rhythm guitar', 'lead guitar', 'bass', 'drums with double-kick passages'], harmony: 'minor riff center with chromatic movement and a controlled contrasting middle section', variants: [
    { title: 'Clockwork Evacuation', premise: 'Workers guide a safe evacuation through a plant after a false alarm reveals neglected exits.', bpm: 176, meter: '4/4', key: 'E minor', lyric: 'Write complete, original lyrics about alertness and collective action, not graphic disaster.', ending: 'Bring the first riff back at full tempo and finish on a synchronized stop.' },
    { title: 'False Meridian', premise: 'A survey team discovers that an official map has hidden a community boundary for decades.', bpm: 192, meter: '4/4', key: 'B minor', lyric: 'Write complete, original narrative lyrics with tightly metered verses and a chantable chorus.', ending: 'Close the final chorus with a descending chromatic riff and clean cutoff.' }
  ] },
  { id: 'metalcore', name: 'Metalcore', family: 'Metal', form: 'punk', cues: ['Metal riffing and hardcore-derived section energy coexist without losing the song form.', 'Breakdown placement is prepared and rhythmically legible.', 'The selected vocal approach is consistent and not silently switched mid-song.'], groove: 'tight syncopated riffs alternating with a clearly signaled halftime breakdown', parts: ['lead vocal', 'rhythm guitar', 'lead guitar', 'bass', 'drums'], harmony: 'minor-centered riff language with a melodic refrain and a purposeful breakdown return', variants: [
    { title: 'Open Circuit', premise: 'A repair team restores an isolated clinic\'s power while deciding what equipment must remain local.', bpm: 148, meter: '4/4', key: 'D minor', lyric: 'Write complete, original lyrics about trust and rebuilding; use one consistent harsh/clean vocal plan stated in the outline.', ending: 'Return from the breakdown to the final refrain and close with a band stop.' },
    { title: 'After the Flood Sirens', premise: 'Neighbors rebuild a block after a flood and disagree over whether to return or relocate.', bpm: 156, meter: '4/4', key: 'F sharp minor', lyric: 'Write complete, original lyrics with distinct verse and refrain cadence; label every vocal section clearly.', ending: 'Resolve the melodic refrain after one final breakdown accent.' }
  ] },
  { id: 'punk-rock', name: 'Punk rock', family: 'Punk', form: 'punk', cues: ['Short, direct forms and a driving band pulse support the lyric.', 'Chord economy is intentional and the hook remains easy to repeat.', 'Instrumental breaks are concise and do not interrupt momentum.'], groove: 'brisk straight eighth-note drive with firm, simple accents', parts: ['lead vocal', 'distorted guitar', 'bass', 'drums'], harmony: 'compact power-chord movement with a clear return to the tonic', variants: [
    { title: 'Notice on the Door', premise: 'Neighbors organize after a landlord posts a sudden closure notice on their shared workshop.', bpm: 174, meter: '4/4', key: 'A major', lyric: 'Write complete, original plain-spoken lyrics with a short communal chorus.', ending: 'Finish with a two-bar stop ending that repeats the title once.' },
    { title: 'Borrow the Van', premise: 'Friends pool favors and tools to help one person leave an unsafe job.', bpm: 188, meter: '4/4', key: 'E major', lyric: 'Write complete, original lyrics with urgent verses and a hopeful, non-sentimental refrain.', ending: 'End immediately after the final chorus hit; no fade.' }
  ] },
  { id: 'pop-punk', name: 'Pop-punk', family: 'Punk', form: 'punk', cues: ['Fast band energy supports a strongly singable melodic chorus.', 'Verses use conversational rhythmic phrasing; the refrain opens into longer notes.', 'The arrangement keeps punk propulsion while preserving pop-level hook clarity.'], groove: 'fast straight backbeat with bright guitar downstrokes', parts: ['lead vocal', 'rhythm guitar', 'lead guitar', 'bass', 'drums'], harmony: 'major/minor pop-punk chord cycle with a clear lift into the chorus', variants: [
    { title: 'Unread at Midnight', premise: 'A narrator drafts but does not send an apology until after a late-night walk.', bpm: 168, meter: '4/4', key: 'G major', lyric: 'Write complete, original lyrics with a concise, repeatable hook and a changed final chorus line.', ending: 'Resolve the last hook with a brisk two-bar instrumental tag.' },
    { title: 'Summer Job Receipt', premise: 'Former coworkers reunite years later and laugh about a chaotic summer job.', bpm: 182, meter: '4/4', key: 'D major', lyric: 'Write complete, original lyrics with specific memories and a chorus that sings cleanly at speed.', ending: 'Finish together on a decisive tonic chord.' }
  ] },
  { id: 'hardcore-punk', name: 'Hardcore punk', family: 'Punk', form: 'punk', cues: ['Compact, high-intensity sections have distinct transitions and countable phrase lengths.', 'The breakdown or stop-time passage is earned and structurally placed.', 'Vocal cadence fits the short form and leaves instrumental rests.'], groove: 'fast, forceful, straight drive with a deliberate halftime contrast', parts: ['lead vocal', 'distorted guitar', 'bass', 'drums'], harmony: 'minimal center with sharp rhythmic changes and an intentional final cadence', variants: [
    { title: 'Keep the Hall Open', premise: 'A volunteer crew resists losing a neighborhood rehearsal space to a quiet redevelopment deal.', bpm: 196, meter: '4/4', key: 'C minor', lyric: 'Write complete, original short-line lyrics that make the shared stakes clear without slogans alone.', ending: 'Place one measured halftime breakdown before a final fast section and stop.' },
    { title: 'Night Shift Safety Board', premise: 'Workers document repeated safety failures and insist on a real inspection before the next shift.', bpm: 204, meter: '4/4', key: 'F minor', lyric: 'Write complete, original lyrics with clipped verse phrasing and one group-response line.', ending: 'Return to the opening accent and end on a coordinated unison hit.' }
  ] },
  { id: 'post-punk', name: 'Post-punk', family: 'Punk', form: 'verse_chorus', cues: ['Bass or guitar ostinato has an independent, repeating identity.', 'Drums maintain a tense, controlled pulse rather than generic punk acceleration.', 'Harmony, space, and vocal delivery create unease with a defined arc.'], groove: 'insistent, angular pulse with deliberate repetition and sharp accents', parts: ['lead vocal', 'prominent bass', 'angular electric guitar', 'drums', 'optional sparse keys'], harmony: 'minor or modal ostinato with one contrasting bridge and a resolved final gesture', variants: [
    { title: 'Office After the Siren', premise: 'A records clerk stays late after an alarm and notices that one file keeps disappearing.', bpm: 124, meter: '4/4', key: 'E minor', lyric: 'Write complete, original observational lyrics with a restrained, clearly articulated vocal line.', ending: 'Allow the bass motif to return alone before the final chord.' },
    { title: 'Museum of Small Repairs', premise: 'A caretaker catalogues tiny repairs made by people who used to work in an empty building.', bpm: 110, meter: '5/4', key: 'A minor', lyric: 'Write complete, original lyrics that scan naturally across five beats and avoid forced syllables.', ending: 'Keep the 5/4 ostinato intact through a short, deliberate close.' }
  ] },
  { id: 'boom-bap', name: 'Boom-bap hip-hop', family: 'Hip-hop', form: 'hip_hop', cues: ['Kick and snare establish a stable, head-nodding pocket.', 'Rap lines align with the bar grid and leave deliberate breath and hook space.', 'The sample/chord loop supports the verses while section changes remain audible.'], groove: 'laid-back, swung boom-bap pocket with clear kick/snare placement', parts: ['lead rap vocal', 'drum beat', 'bass', 'sampled or keyed chord texture', 'hook vocal'], harmony: 'short loop with a purposeful turnaround or contrast in the bridge', variants: [
    { title: 'Receipts in the Drawer', premise: 'A young organizer traces a neighborhood project from handwritten budgets to a completed community kitchen.', bpm: 92, meter: '4/4', key: 'C minor', lyric: 'Write full original rap verses with internally varied rhyme, clear breath points, and a memorable hook.', ending: 'Resolve the sample loop after the final hook and stop cleanly.' },
    { title: 'Bus Route 14', premise: 'A night bus driver describes the different lives that pass through one route over a week.', bpm: 86, meter: '4/4', key: 'F minor', lyric: 'Write complete original rap lyrics with narrative detail and natural bar alignment; do not cram every beat.', ending: 'Close on the hook with the beat dropping out for its last line.' }
  ] },
  { id: 'trap', name: 'Trap', family: 'Hip-hop', form: 'hip_hop', cues: ['Sub-bass and kick placement define the low end without obscuring the vocal.', 'Hi-hat subdivision is controlled and varied, not a constant roll.', 'The hook, verse cadence, and beat arrangement have distinct functions.'], groove: 'modern trap half-time pocket with selective rapid hi-hat figures', parts: ['lead rap or melodic vocal', '808 bass', 'kick and snare/clap', 'hi-hats', 'sparse synth or keys'], harmony: 'minimal minor-key loop with clear space for cadence and a controlled tonal shift', variants: [
    { title: 'Two Phones, One Promise', premise: 'A courier balances a demanding schedule while keeping one promise to a younger sibling.', bpm: 142, meter: '4/4', key: 'G minor', lyric: 'Write complete original lyrics with a distinct refrain, measured verse cadence, and no glamorized harm.', ending: 'Drop the drums under the final hook line, then close on the bass root.' },
    { title: 'Clean Shirt Sunday', premise: 'A narrator prepares for a family visit and reflects on how success changed their daily routine.', bpm: 128, meter: '4/4', key: 'D minor', lyric: 'Write complete original melodic rap lyrics with natural breath points and a coherent story.', ending: 'Finish with a short instrumental tag that resolves the loop.' }
  ] },
  { id: 'conscious-rap', name: 'Conscious rap', family: 'Hip-hop', form: 'hip_hop', cues: ['The beat makes space for intelligible, information-rich lyrics.', 'Verse structure develops a coherent argument or narrative rather than disconnected slogans.', 'The hook summarizes or reframes the subject without replacing the verses.'], groove: 'steady, lyric-forward hip-hop pocket with restrained instrumental density', parts: ['lead rap vocal', 'drums', 'bass', 'keys or sample', 'optional backing response'], harmony: 'repeating support with a modest bridge change tied to the narrative turn', variants: [
    { title: 'Minutes from the Meeting', premise: 'Residents debate a proposed transit change and find common ground in who needs the route most.', bpm: 88, meter: '4/4', key: 'D minor', lyric: 'Write complete original rap verses that fairly present multiple views and land on a precise refrain.', ending: 'Let the final hook conclude the argument and resolve the instrumental.' },
    { title: 'Names on the Plaque', premise: 'A student researching a school memorial discovers that overlooked community members built the institution.', bpm: 96, meter: '4/4', key: 'A minor', lyric: 'Write complete original lyrics with specific details, natural bar-length phrasing, and a reflective hook.', ending: 'Close with one stripped final line and a resolved chord.' }
  ] },
  { id: 'contemporary-rnb', name: 'Contemporary R&B', family: 'R&B and Soul', form: 'verse_chorus', cues: ['A vocal-forward melody uses intentional rhythmic placement and controlled ornament.', 'Bass, drums, and chords create a syncopated but stable pocket.', 'Harmony uses color without losing the tonal and lyrical center.'], groove: 'relaxed syncopated pocket with a defined kick, snare, and bass relationship', parts: ['lead vocal', 'bass', 'drums or programmed beat', 'electric keys', 'subtle backing vocals'], harmony: 'extended chord colors and smooth voice-leading with a clear refrain landing', variants: [
    { title: 'A Better Kind of Quiet', premise: 'A couple learns to set boundaries without treating silence as rejection.', bpm: 82, meter: '4/4', key: 'F major', lyric: 'Write complete original lyrics with close, conversational verses and a spacious chorus melody.', ending: 'Finish with a final vocal line over a resolved keys chord.' },
    { title: 'Carry the Grocery Bags', premise: 'A small everyday act of care changes the narrator’s view of an uneven relationship.', bpm: 94, meter: '6/8', key: 'B-flat major', lyric: 'Write complete original lyrics with clear syllable placement and a restrained bridge turn.', ending: 'Return to the refrain once and close without a long melisma coda.' }
  ] },
  { id: 'neo-soul', name: 'Neo-soul', family: 'R&B and Soul', form: 'verse_chorus', cues: ['Warm, live-feeling groove and chord voicings have independent musical detail.', 'The lead vocal phrasing sits in the pocket and leaves room for instrumental responses.', 'Harmonic color supports the song without making every bar a new chord event.'], groove: 'laid-back pocket with human bass/drum placement and subtle syncopation', parts: ['lead vocal', 'electric piano', 'bass', 'live-feeling drums', 'guitar or horns'], harmony: 'rich extended voicings, smooth voice-leading, and a legible tonal home', variants: [
    { title: 'Sunday Table', premise: 'A family meal exposes an old disagreement, but listening makes a new conversation possible.', bpm: 78, meter: '4/4', key: 'E-flat major', lyric: 'Write complete original lyrics with nuanced verses and a warm, memorable refrain.', ending: 'Let a short band vamp resolve naturally after the final vocal phrase.' },
    { title: 'Window Herb Garden', premise: 'A person tending a small apartment garden decides to stay through one more difficult season.', bpm: 86, meter: '6/8', key: 'A-flat major', lyric: 'Write complete original lyrics with a lilting line shape and restrained vocal runs.', ending: 'Resolve the final refrain over a simple, settled bass movement.' }
  ] },
  { id: 'funk', name: 'Funk', family: 'Funk and Disco', form: 'verse_chorus', cues: ['Bass and drums interlock as the main hook, including intentional rests.', 'Guitar or keys add short rhythmic punctuation rather than continuous chords.', 'The groove stays stable while sections vary through role entry and response.'], groove: 'syncopated, tightly interlocked bass-and-drum pocket', parts: ['bass', 'drums', 'rhythm guitar', 'clavinet or keys', 'lead vocal', 'horns or backing responses'], harmony: 'short vamp with a clear contrasting bridge and return to the groove', variants: [
    { title: 'Turn the Sign Around', premise: 'A small repair shop closes for the night and its crew celebrates finishing a hard week.', bpm: 106, meter: '4/4', key: 'E minor', lyric: 'Write complete original lyrics with playful, precise phrasing and a chantable refrain.', ending: 'Use a brief call-and-response tag over the main vamp, then stop together.' },
    { title: 'Pocket Full of Change', premise: 'A neighborhood fundraiser grows from a single jar on a counter into a block-wide effort.', bpm: 112, meter: '4/4', key: 'G minor', lyric: 'Write complete original lyrics that keep the story clear and leave space for band answers.', ending: 'Bring back the bass hook and close with a coordinated band hit.' }
  ] },
  { id: 'disco', name: 'Disco', family: 'Funk and Disco', form: 'club', cues: ['Four-on-the-floor kick supports a buoyant bass and string/keyboard pulse.', 'The groove remains danceable while the song has clear vocal sections and transitions.', 'The chorus creates a memorable release without turning every part into a drop.'], groove: 'steady four-on-the-floor dance pulse with syncopated bass', parts: ['lead vocal', 'disco bass', 'four-on-the-floor drums', 'rhythm guitar', 'strings or bright keys', 'backing vocals'], harmony: 'bright repeating progression with a lifted chorus and distinct breakdown', variants: [
    { title: 'One More Block', premise: 'Friends escort a nervous newcomer across town to a late-night dance and make them feel welcome.', bpm: 120, meter: '4/4', key: 'A major', lyric: 'Write complete original lyrics with an inclusive chorus and verses that tell the journey.', ending: 'Complete the final chorus and use an eight-bar instrumental outro with a clear final hit.' },
    { title: 'Mirror Ball Weather', premise: 'A couple chooses to celebrate a small milestone at home when their planned venue closes.', bpm: 116, meter: '4/4', key: 'F major', lyric: 'Write complete original lyrics with warm, specific detail and a chorus built for group vocals.', ending: 'End the last chorus on the tonic after a short strings-and-bass tag.' }
  ] },
  { id: 'house', name: 'House', family: 'Electronic Dance', form: 'club', cues: ['Four-on-the-floor pulse and bassline define the dance foundation.', 'Builds, breakdowns, and drops are proportioned and musically distinct.', 'Harmonic and vocal hooks evolve across the form instead of looping unchanged.'], groove: 'four-on-the-floor kick with syncopated house bass and steady hats', parts: ['kick', 'house bass', 'hats and claps', 'chord stab or pad', 'optional vocal hook', 'transition percussion'], harmony: 'short repeated chord cycle with a purposeful lift at the main drop', variants: [
    { title: 'Open Windows at Five', premise: 'A night-shift group walks home at sunrise and watches the city change color.', bpm: 124, meter: '4/4', key: 'C major', lyric: 'Write a complete original vocal-house song with a concise repeated hook and sparse verse text.', ending: 'After the final drop, give the listener a DJ-usable eight-bar outro and finish cleanly.' },
    { title: 'Shared Frequency', premise: 'Distant friends reconnect through a community radio broadcast during a heatwave.', bpm: 126, meter: '4/4', key: 'F minor', lyric: 'Write complete original lyrics with an identifiable refrain and no overlong spoken intro.', ending: 'Resolve the final drop, then close with the opening chord motif.' }
  ] },
  { id: 'techno', name: 'Techno', family: 'Electronic Dance', form: 'club', cues: ['A steady four-on-the-floor pulse drives gradual, controlled evolution.', 'Timbres and percussion change in purposeful layers, not random fills.', 'The long form includes tension, release, and a planned exit.'], groove: 'four-on-the-floor kick with disciplined syncopated percussion', parts: ['kick', 'sub bass', 'sequenced synth motif', 'hats and percussion', 'atmospheric texture', 'transition effects'], harmony: 'minimal tonal center or two-note motif with purposeful tension and resolution', variants: [
    { title: 'Signal Room 04', premise: 'An overnight technician maintains a remote relay station through a storm.', bpm: 128, meter: '4/4', key: 'D minor', lyricMode: 'instrumental', lyric: 'Instrumental only: create a complete non-vocal track with no lyric, chant, or implied singer.', ending: 'Remove layers in a planned DJ outro and end on a complete final bar.' },
    { title: 'Underpass Clock', premise: 'A commuter crosses an underpass at the same minute every night and gradually notices a new mural.', bpm: 132, meter: '4/4', key: 'A minor', lyricMode: 'instrumental', lyric: 'Instrumental only: express the changing scene through motif, texture, and pacing; add no vocals.', ending: 'Let the central sequence resolve before a measured eight-bar exit.' }
  ] },
  { id: 'drum-and-bass', name: 'Drum and bass', family: 'Electronic Dance', form: 'club', cues: ['Fast breakbeat subdivisions remain clear over a stable half-time or double-time feel.', 'Sub-bass and break rhythm occupy distinct roles.', 'The arrangement contains a prepared breakdown and return to the main groove.'], groove: 'fast syncopated breakbeat with controlled snare placement and sub-bass', parts: ['breakbeat drums', 'sub bass', 'synth bass or motif', 'pads', 'transition percussion', 'optional vocal hook'], harmony: 'minor or modal loop with a clear tension-and-release arrangement arc', variants: [
    { title: 'Platform Change', premise: 'A traveler reroutes through unfamiliar stations after a line closure and reaches a friend in time.', bpm: 174, meter: '4/4', key: 'F minor', lyric: 'Write complete original lyrics with a short hook and verses that leave room for the breakbeat.', ending: 'Return to the main break for the final drop and close on a resolved sub-bass note.' },
    { title: 'Rain on the Rooftop Antenna', premise: 'A student repairs a rooftop antenna to hear a distant community radio show during a storm.', bpm: 168, meter: '4/4', key: 'C minor', lyricMode: 'instrumental', lyric: 'Instrumental only: tell the story through recurring motif and arrangement; no vocal or lyric material.', ending: 'Resolve the motif and taper into a complete, countable outro.' }
  ] },
  { id: 'ambient-electronic', name: 'Ambient electronic', family: 'Electronic Dance', form: 'ambient', cues: ['Texture evolves slowly around a recognizable musical motif.', 'Harmonic pacing and dynamics form a complete arc rather than an unending pad.', 'The ending resolves or deliberately suspends the material as specified.'], groove: 'free or very restrained pulse with deliberate pacing', parts: ['sustained synth', 'evolving arpeggio or motif', 'low drone or bass', 'soft percussion if requested'], harmony: 'slow modal or tonal movement with one clearly prepared harmonic destination', variants: [
    { title: 'Ice Moving Under the Lake', premise: 'A field researcher listens from shore as winter ice shifts through the night.', bpm: 68, meter: '4/4', key: 'D minor', lyricMode: 'instrumental', lyric: 'Instrumental only: do not add vocals; create a complete six-part arc through texture and harmony.', ending: 'Resolve the final motif into a quiet tonic coda, not an abrupt crop.' },
    { title: 'Archive of Breathing Machines', premise: 'A hospital technician preserves the hum of old equipment before it is removed from a ward.', bpm: 72, meter: '5/4', key: 'G minor', lyricMode: 'instrumental', lyric: 'Instrumental only: use the five-beat cycle as a stable frame and add no vocal material.', ending: 'Let the final five-beat phrase complete before the coda.' }
  ] },
  { id: 'swing-jazz', name: 'Swing jazz', family: 'Jazz', form: 'jazz', cues: ['Swing subdivision is explicit and consistent through head and solo sections.', 'Walking bass and ride/snare roles support a countable pulse.', 'The melody is shaped as a theme, and solo space has clear chorus boundaries.'], groove: 'medium swing with ride-cymbal pulse and walking bass', parts: ['piano', 'upright bass', 'drum kit', 'saxophone or trumpet lead', 'optional guitar'], harmony: 'jazz changes with clear voice-leading and a resolved head cadence', variants: [
    { title: 'The Bakery Before Opening', premise: 'A baker and delivery driver share a quiet joke during the first hour before sunrise.', bpm: 142, meter: '4/4', key: 'B-flat major', lyricMode: 'instrumental', lyric: 'Instrumental only: state a memorable horn or piano head and leave bounded solo choruses.', ending: 'Return to the head and play a short written coda to a clear cadence.' },
    { title: 'Lost Umbrella Quartet', premise: 'A small combo follows an umbrella through a rainy neighborhood as it changes hands.', bpm: 128, meter: '4/4', key: 'F major', lyricMode: 'instrumental', lyric: 'Instrumental only: use a light swing head, bounded improvisation space, and no vocals.', ending: 'Reprise the head and land together on the final tonic chord.' }
  ] },
  { id: 'jazz-fusion', name: 'Jazz fusion', family: 'Jazz', form: 'jazz', cues: ['Jazz harmony and improvisational development coexist with a defined electric groove.', 'Bass, drums, and harmonic instruments have independent parts and clear handoffs.', 'The head returns after solo sections so the form remains legible.'], groove: 'electric, syncopated fusion groove with controlled subdivision changes', parts: ['electric bass', 'drums', 'electric piano or synth', 'electric guitar', 'lead sax or synth'], harmony: 'extended chords, purposeful modal sections, and a recognizable melodic head', variants: [
    { title: 'Lift Bridge Telemetry', premise: 'Engineers test a new lift bridge at dawn while a musician watches from the river path.', bpm: 116, meter: '7/8', key: 'E Dorian', lyricMode: 'instrumental', lyric: 'Instrumental only: make the seven-beat head memorable and keep solo choruses countable.', ending: 'Return to the head, finish the meter cycle, and cadence clearly.' },
    { title: 'Night Market Circuit', premise: 'A courier crosses a crowded market and recognizes the same melody from three different stalls.', bpm: 104, meter: '4/4', key: 'A Dorian', lyricMode: 'instrumental', lyric: 'Instrumental only: assign a distinct motif to the head and develop it in bounded solos.', ending: 'Reprise the opening motif and end on the stated tonal center.' }
  ] },
  { id: 'electric-blues', name: 'Electric blues', family: 'Blues', form: 'blues', cues: ['The brief specifies a 12-bar blues cycle and the composition preserves it.', 'Blue-note bends or inflections are represented as melodic intent, not mistaken for chord changes.', 'Shuffle or straight feel is explicitly chosen and maintained.'], groove: 'medium shuffle with a stable backbeat and walking or repeating bass', parts: ['lead vocal', 'electric blues guitar', 'bass', 'drums', 'optional piano or organ'], harmony: 'I-IV-V twelve-bar form with a clear turnaround and vocal phrasing over the bar line', variants: [
    { title: 'Repair Ticket 218', premise: 'A mechanic stays after closing to fix a neighbor’s old car before a medical appointment.', bpm: 92, meter: '4/4', key: 'A blues', lyric: 'Write complete original lyrics in three distinct 12-bar verses with a repeated-line blues pattern.', ending: 'Play one final turnaround and resolve to the tonic.' },
    { title: 'Sunday Rain Check', premise: 'A musician cancels a trip because rain reveals a leak that needs a neighbor’s help.', bpm: 78, meter: '12/8', key: 'E blues', lyric: 'Write complete original lyrics with a slow 12/8 blues cadence and clear line spacing.', ending: 'Finish the final 12-bar chorus with a measured tonic tag.' }
  ] },
  { id: 'country-americana', name: 'Country / Americana', family: 'Roots', form: 'roots', cues: ['Lyrics tell a specific story with a clear narrator and grounded details.', 'Roots instrumentation and vocal inflection are assigned musical roles.', 'The chorus or refrain earns its return through the verse narrative.'], groove: 'country two-step or restrained roots backbeat, selected per case', parts: ['lead vocal', 'acoustic guitar', 'bass', 'drums or brushed percussion', 'pedal steel, fiddle, or mandolin'], harmony: 'clear roots progression with melodic voice-leading and a resolved final refrain', variants: [
    { title: 'County Fair Cleanup', premise: 'A volunteer stays after the county fair and finds a lost child’s drawing beneath a bench.', bpm: 104, meter: '4/4', key: 'G major', lyric: 'Write complete original story lyrics with concrete place details and an unforced refrain.', ending: 'Resolve the final refrain with a short fiddle or steel response.' },
    { title: 'Fence Line Letters', premise: 'Two neighboring families reconcile after finding letters that explain an old property dispute.', bpm: 88, meter: '3/4', key: 'D major', lyric: 'Write complete original lyrics with a waltz cadence and distinct verses for each perspective.', ending: 'Bring both perspectives together in a final refrain and close on the home chord.' }
  ] },
  { id: 'folk-singer-songwriter', name: 'Folk singer-songwriter', family: 'Roots', form: 'roots', cues: ['The lyric and melody lead; accompaniment supports intelligibility.', 'A recurring melodic or instrumental motif connects the verses.', 'The form develops the story and reaches a deliberate ending.'], groove: 'acoustic fingerstyle or strummed pulse, specified per case', parts: ['lead vocal', 'acoustic guitar or piano', 'optional harmony vocal', 'optional cello or light percussion'], harmony: 'transparent chords with a purposeful borrowed color or modal turn', variants: [
    { title: 'Inventory of the Porch', premise: 'A person helps an older neighbor pack a porch before the house is sold.', bpm: 82, meter: '3/4', key: 'C major', lyric: 'Write complete original narrative lyrics with precise images and no generic inspirational ending.', ending: 'Close after the last story line with a resolved instrumental phrase.' },
    { title: 'Borrowed Bicycle', premise: 'A teenager returns a borrowed bicycle to a former teacher and shares where life has led.', bpm: 96, meter: '4/4', key: 'E minor', lyric: 'Write complete original lyrics with a conversational verse and a refrain that changes on its last return.', ending: 'Return to the opening picking motif and resolve the final chord.' }
  ] },
  { id: 'roots-reggae', name: 'Roots reggae', family: 'Reggae', form: 'reggae', cues: ['Offbeat guitar or keyboard skank is distinct from the bass line.', 'One-drop or steppers pattern is explicitly chosen and stable.', 'Bass carries melodic motion while vocal phrases leave space in the groove.'], groove: 'roots-reggae one-drop with relaxed offbeat skank and bass-led movement', parts: ['lead vocal', 'bass', 'drums', 'offbeat guitar or keys', 'organ bubble', 'optional backing responses'], harmony: 'short cyclic progression with a clear refrain and intentional turnaround', variants: [
    { title: 'Water Tank Sunday', premise: 'Neighbors share a repaired water tank during a dry week and plan fair access for the block.', bpm: 78, meter: '4/4', key: 'A minor', lyric: 'Write complete original lyrics about cooperation and stewardship, with a relaxed refrain and no slogans alone.', ending: 'Return to the opening groove and finish on a clear tonic.' },
    { title: 'Morning Ferry Queue', premise: 'Commuters wait for the first ferry after a storm and help an older passenger carry supplies.', bpm: 84, meter: '4/4', key: 'D major', lyric: 'Write complete original lyrics with call-and-response options and space between vocal phrases.', ending: 'Close after the final response with a brief band tag.' }
  ] }
];

// The benchmark denominator is the user's four locked 8-style coverage groups.
// Earlier subgenres are retained only as two contrastive variants inside those groups.
const legacyById = new Map(legacyNamedStyles.map(style => [style.id, style]));
const fromLegacy = (styleId, variantIndex, styleVariant) => {
  const source = legacyById.get(styleId);
  if (!source?.variants?.[variantIndex]) throw new Error(`Missing source case ${styleId}/${variantIndex}.`);
  return { ...source.variants[variantIndex], form: source.form, styleVariant };
};
const exactGroup = ({ id, name, family, cues, groove, parts, harmony, form, variants }) => ({ id, name, family, coverageGroup: family, cues, groove, parts, harmony, form, variants });
const namedStyles = [
  { ...legacyById.get('pop'), coverageGroup: 'Song/band' },
  exactGroup({ id: 'rock', name: 'Rock', family: 'Song/band', form: 'verse_chorus', cues: ['A guitar-led band arrangement gives bass and drums distinct, audible roles.', 'The verse and chorus have different melodic or harmonic functions.', 'Section lift comes from planned arrangement contrast and a complete ending.'], groove: 'rock backbeat with riff-linked accents', parts: ['lead vocal', 'rhythm guitar', 'lead guitar', 'bass', 'drums'], harmony: 'riff-led tonal movement with a clear refrain and cadence', variants: [
    fromLegacy('classic-rock', 0, 'classic rock'), fromLegacy('alternative-rock', 1, 'alternative rock')
  ] }),
  exactGroup({ id: 'metal', name: 'Metal', family: 'Song/band', form: 'verse_chorus', cues: ['Low-register guitar and bass work together as a defined structural voice.', 'Drum accents and rests articulate the riff and planned section changes.', 'The arrangement controls density and resolves the final phrase intentionally.'], groove: 'heavy riff-centered pulse with clearly placed accents', parts: ['lead vocal', 'low-tuned guitar', 'bass', 'drums', 'optional lead guitar'], harmony: 'minor or modal riff center with controlled chromatic movement', variants: [
    fromLegacy('groove-metal', 0, 'groove metal'), fromLegacy('doom-metal', 1, 'doom metal')
  ] }),
  exactGroup({ id: 'punk-hardcore', name: 'Punk/hardcore', family: 'Song/band', form: 'punk', cues: ['The band keeps a direct, countable pulse and changes sections with purpose.', 'Vocal phrasing fits the urgency while leaving the arrangement readable.', 'The composition uses a full form and a deliberate stop, tag, or cadence.'], groove: 'driving punk pulse with selected half-time or stop-time contrast', parts: ['lead vocal', 'rhythm guitar', 'bass', 'drums', 'optional second guitar'], harmony: 'compact power-chord or modal movement with a strong refrain', variants: [
    fromLegacy('punk-rock', 0, 'punk rock'), fromLegacy('hardcore-punk', 1, 'hardcore punk')
  ] }),
  exactGroup({ id: 'hip-hop-rap', name: 'Hip-hop/rap', family: 'Song/band', form: 'hip_hop', cues: ['Drum and bass establish a repeatable pocket that leaves space for the voice.', 'Rap phrasing aligns to the bar grid with planned breath and emphasis.', 'The hook, beat changes, and ending are written into the complete form.'], groove: 'sample-led or programmed hip-hop pocket with clear kick/snare placement', parts: ['lead rap vocal', 'drums', 'bass', 'chord or sample texture', 'hook vocal'], harmony: 'focused loop with a purposeful section change or turnaround', variants: [
    fromLegacy('boom-bap', 0, 'boom-bap'), fromLegacy('conscious-rap', 1, 'conscious rap')
  ] }),
  exactGroup({ id: 'trap', name: 'Trap', family: 'Song/band', form: 'hip_hop', cues: ['Sub-bass and kick pattern define the low-end pulse without masking the vocal.', 'Hi-hat subdivisions and rolls are intentional, varied, and bar-aware.', 'The hook and contrast sections are complete, with a written ending.'], groove: 'programmed trap pulse with controlled subdivisions and bass movement', parts: ['lead vocal', '808 or sub bass', 'kick/snare', 'hi-hats', 'synth or sampled hook'], harmony: 'sparse loop with a clear tonal center and planned hook contrast', variants: [
    fromLegacy('trap', 0, 'melodic trap'), fromLegacy('trap', 1, 'minimal trap')
  ] }),
  exactGroup({ id: 'r-and-b-soul', name: 'R&B/soul', family: 'Song/band', form: 'verse_chorus', cues: ['The lead vocal remains central and phrases naturally over the pocket.', 'Chord color and bass movement support the emotional arc with clear voice-leading.', 'The refrain changes or deepens through arrangement and reaches a complete cadence.'], groove: 'laid-back pocket with purposeful syncopation and warm bass', parts: ['lead vocal', 'bass', 'drums', 'keyboard or guitar harmony', 'optional backing vocals'], harmony: 'extended colors around a clear tonal home and vocal cadence', variants: [
    fromLegacy('contemporary-rnb', 0, 'contemporary R&B'), fromLegacy('neo-soul', 1, 'neo-soul')
  ] }),
  exactGroup({ id: 'funk', name: 'Funk', family: 'Song/band', form: 'verse_chorus', cues: ['Bass and rhythm parts interlock into a clear syncopated groove.', 'Short ensemble hits and rests are coordinated rather than ornamental clutter.', 'The groove develops across the full arrangement and ends with a written figure.'], groove: 'syncopated bass-led groove with tight ensemble accents', parts: ['bass', 'drums', 'rhythm guitar', 'keys or horns', 'optional lead vocal'], harmony: 'compact vamp with selective color and a clear ending cadence', variants: [
    fromLegacy('funk', 0, 'classic funk'), fromLegacy('funk', 1, 'modern funk')
  ] }),
  exactGroup({ id: 'electronic-dance', name: 'Electronic/dance', family: 'Electronic', form: 'club', cues: ['The pulse, sound layers, and transitions are arranged across a complete timeline.', 'Builds and releases come from rhythmic, harmonic, or textural development.', 'The outro and ending are written as musical events, not left to an infinite loop.'], groove: 'four-on-the-floor or syncopated dance pulse chosen for the requested variation', parts: ['kick or low percussion', 'bass synth', 'chord or texture layer', 'lead synth', 'transition percussion'], harmony: 'cyclic tonal or modal center with a planned lift and resolution', variants: [
    { styleVariant: 'festival electro', title: 'Switchyard Signal', premise: 'A night crew coordinates a safe changeover at an electric rail junction before dawn.', bpm: 126, meter: '4/4', key: 'A minor', form: 'club', groove: 'driving four-on-the-floor kick with a syncopated synth bass and staged builds', roles: ['kick', 'synth bass', 'lead synth', 'chord layer', 'transition percussion'], harmony: 'minor loop with a bright final-drop lift and resolved coda', lyricMode: 'instrumental', lyric: 'Instrumental; develop a short synthesizer hook through intro, builds, drops, breakdown, and outro.', ending: 'Finish the last full drop, then write a measured eight-bar DJ outro.' },
    { styleVariant: 'downtempo dance', title: 'Late Platform Lights', premise: 'A station cleaner finishes a quiet shift as the final train crosses the river.', bpm: 96, meter: '4/4', key: 'D minor', form: 'club', groove: 'soft broken-kick dance pulse with spacious bass syncopation', roles: ['soft kick', 'sub bass', 'electric piano', 'filtered percussion', 'ambient texture'], harmony: 'two-chord minor center with a slow major-color release in the coda', lyricMode: 'instrumental', lyric: 'Instrumental; let a short keyboard motif return with subtle but audible variation.', ending: 'Remove drums in stages and finish on a written sustained chord and silence.' }
  ] }),
  exactGroup({ id: 'synth-pop', name: 'Synth-pop', family: 'Electronic', form: 'verse_chorus', cues: ['Synth parts carry distinct bass, chord, and hook roles.', 'A memorable sung refrain has clear contrast from the verse.', 'Electronic textures support a complete pop form and intentional ending.'], groove: 'precise electronic pulse with melodic bass and clear backbeat', parts: ['lead vocal', 'synth bass', 'drum machine', 'chord synth', 'lead synth hook'], harmony: 'accessible tonal progression with a planned bridge or lift', variants: [fromLegacy('synth-pop', 0, 'classic synth-pop'), fromLegacy('synth-pop', 1, 'modern synth-pop')] }),
  exactGroup({ id: 'disco', name: 'Disco', family: 'Electronic', form: 'club', cues: ['Four-on-the-floor pulse and bass groove remain stable and danceable.', 'Strings, guitar, keys, or brass use distinct arranged responses.', 'The song has a complete refrain and an ending that works beyond a loop.'], groove: 'steady four-on-the-floor with syncopated bass and bright subdivision', parts: ['lead vocal', 'kick/snare', 'bass', 'rhythm guitar or keys', 'strings or brass'], harmony: 'repeating major/minor progression with clear hook cadence', variants: [fromLegacy('disco', 0, 'orchestral disco'), fromLegacy('disco', 1, 'modern disco')] }),
  exactGroup({ id: 'house', name: 'House', family: 'Electronic', form: 'club', cues: ['Four-on-the-floor kick anchors a sustained club groove.', 'Bass, chords, and percussion evolve through planned layer changes.', 'The breakdown, return, and DJ outro are all represented in the form.'], groove: 'four-on-the-floor house pulse with syncopated bass and offbeat accents', parts: ['kick', 'house bass', 'offbeat chord stab', 'percussion', 'optional vocal hook'], harmony: 'short loop with color changes arranged at section boundaries', variants: [fromLegacy('house', 0, 'deep house'), fromLegacy('house', 1, 'piano house')] }),
  exactGroup({ id: 'techno', name: 'Techno', family: 'Electronic', form: 'club', cues: ['Repetition evolves through automation-like musical changes, not static duplication.', 'Kick, percussion, and bass remain rhythmically coherent and distinct.', 'The arrangement completes its buildup, release, and written ending.'], groove: 'steady machine pulse with deliberate subdivision and textural variation', parts: ['kick', 'sub bass', 'sequenced synth', 'percussion', 'atmospheric layer'], harmony: 'minimal tonal or modal center with tension shaped through timbre and timing', variants: [fromLegacy('techno', 0, 'Detroit-inspired techno'), fromLegacy('techno', 1, 'industrial techno')] }),
  exactGroup({ id: 'drum-and-bass', name: 'Drum & bass', family: 'Electronic', form: 'club', cues: ['Breakbeat drums maintain a fast, legible pulse.', 'Sub-bass and drum syncopation fit together without obscuring the phrase grid.', 'Breakdown and drop sections develop a complete long-form dance arrangement.'], groove: 'fast breakbeat with syncopated kick/snare and sustained sub-bass', parts: ['breakbeat drums', 'sub bass', 'chord texture', 'lead synth or vocal', 'transition effects'], harmony: 'minor or modal loop with a planned breakdown and return', variants: [fromLegacy('drum-and-bass', 0, 'liquid drum & bass'), fromLegacy('drum-and-bass', 1, 'neurofunk')] }),
  exactGroup({ id: 'breakbeat', name: 'Breakbeat', family: 'Electronic', form: 'club', cues: ['The broken drum pattern is the defining pulse and remains countable.', 'Bass syncopation and sample or synth layers reinforce the break rather than flatten it.', 'The full arrangement includes distinct transitions and a deliberate ending.'], groove: 'syncopated broken-beat loop with clear kick/snare accents', parts: ['breakbeat drums', 'bass', 'sampled chord layer', 'lead texture', 'transition percussion'], harmony: 'short loop with a contrasting breakdown and full return', variants: [
    { styleVariant: 'big beat', title: 'Forklift Ballet', premise: 'A warehouse crew moves heavy pallets through a narrow aisle before the loading window closes.', bpm: 110, meter: '4/4', key: 'E minor', form: 'club', groove: 'heavy sampled break with punchy bass and deliberate stop-start accents', roles: ['breakbeat drums', 'bass', 'sampled guitar', 'synth hook', 'percussion hits'], harmony: 'riff-centered minor loop with a contrasting breakdown', lyricMode: 'instrumental', lyric: 'Instrumental; develop a short riff through breaks, returns, and a complete outro.', ending: 'Return to the main break for a final four-bar phrase and synchronized stop.' },
    { styleVariant: 'broken beat', title: 'Rain Check Dispatch', premise: 'A bicycle courier waits under an awning and replans a route around a flooded street.', bpm: 116, meter: '4/4', key: 'F minor', form: 'club', groove: 'loose syncopated broken-beat drums with warm bass and offbeat chords', roles: ['broken-beat drums', 'bass', 'electric piano', 'soft synth', 'percussion'], harmony: 'jazzy minor-seven loop with a purposeful final cadence', lyricMode: 'instrumental', lyric: 'Instrumental; keep the chord groove and drum break in clear dialogue.', ending: 'Reduce percussion across a written eight-bar coda and end on the home chord.' }
  ] }),
  exactGroup({ id: 'ambient-drone', name: 'Ambient/drone', family: 'Electronic', form: 'ambient', cues: ['Sustained material develops through pitch, texture, register, or density.', 'A recognizable musical idea returns or transforms across the timeline.', 'The composition has an intentional coda and does not rely on an endless loop.'], groove: 'free or gently pulsed time chosen to serve the texture', parts: ['sustained tonal layer', 'low drone', 'slow motif voice', 'optional soft percussion'], harmony: 'slow modal or tonal change with controlled dissonance and an intentional close', variants: [fromLegacy('ambient-electronic', 0, 'ambient electronic'), fromLegacy('dream-pop', 1, 'dream-pop atmosphere')] }),
  exactGroup({ id: 'jazz', name: 'Jazz', family: 'Acoustic/composed', form: 'jazz', cues: ['The head, accompaniment, solo space, and return are individually planned.', 'Harmony and voice-leading serve the stated form and tonal destination.', 'Swing or straight feel is explicit and stable through transitions and coda.'], groove: 'swinging or straight jazz pulse, selected for the prompt', parts: ['lead instrument or vocal', 'piano or guitar', 'bass', 'drums', 'optional horn or second lead'], harmony: 'jazz chord movement with clear phrase boundaries and final cadence', variants: [fromLegacy('swing-jazz', 0, 'swing jazz'), fromLegacy('jazz-fusion', 1, 'jazz fusion')] }),
  exactGroup({ id: 'blues', name: 'Blues', family: 'Acoustic/composed', form: 'blues', cues: ['Blues phrasing and harmonic cycle are explicitly planned.', 'Turnarounds and melodic responses reinforce rather than obscure the form.', 'Shuffle or straight feel is clear, with a complete final turnaround or cadence.'], groove: 'shuffle, slow blues, or straight blues pulse as specified per case', parts: ['lead vocal or guitar', 'bass', 'drums', 'chordal instrument', 'optional response instrument'], harmony: 'blues form with purposeful turnaround and tonic destination', variants: [fromLegacy('electric-blues', 0, 'electric blues shuffle'), fromLegacy('electric-blues', 1, 'slow blues')] }),
  exactGroup({ id: 'country-americana', name: 'Country/Americana', family: 'Acoustic/composed', form: 'roots', cues: ['A specific narrator and place anchor the lyric and melodic choices.', 'Roots instrumentation has assigned roles and supports the voice.', 'The refrain resolves the story and the arrangement ends with a complete cadence.'], groove: 'two-step, waltz, or restrained roots backbeat as specified per case', parts: ['lead vocal', 'acoustic guitar', 'bass', 'drums or brushed percussion', 'fiddle, steel, or mandolin'], harmony: 'roots progression with a purposeful bridge or turnaround', variants: [fromLegacy('country-americana', 0, 'country'), fromLegacy('country-americana', 1, 'Americana')] }),
  exactGroup({ id: 'folk-acoustic', name: 'Folk/acoustic', family: 'Acoustic/composed', form: 'roots', cues: ['Melody and words lead while accompaniment supports intelligibility.', 'A recurring motif links sections and develops with the narrative.', 'The arrangement reaches a complete intentional ending.'], groove: 'fingerpicked, strummed, or light acoustic pulse as specified per case', parts: ['lead vocal', 'acoustic guitar or piano', 'bass or low accompaniment', 'optional harmony or light percussion'], harmony: 'transparent chords with a purposeful modal or borrowed-color turn', variants: [fromLegacy('folk-singer-songwriter', 0, 'folk ballad'), fromLegacy('folk-singer-songwriter', 1, 'acoustic singer-songwriter')] }),
  exactGroup({ id: 'gospel', name: 'Gospel', family: 'Acoustic/composed', form: 'gospel', cues: ['Lead and response parts remain textually and rhythmically legible.', 'The harmony and dynamics build through planned phrases toward the final refrain.', 'The cadence closes the whole arrangement after the climax.'], groove: 'gospel pocket chosen for the prompt with clear backbeat or compound pulse', parts: ['lead vocal', 'choir or response voices', 'piano or organ', 'bass', 'drums', 'optional strings or brass'], harmony: 'gospel cadences with a prepared lift and final resolution', variants: [
    { styleVariant: 'traditional choir gospel', title: 'The Hall Opens Again', premise: 'A neighborhood congregation restores a flood-damaged community hall and welcomes its first gathering.', bpm: 76, meter: '6/8', key: 'B-flat major', form: 'gospel', roles: ['lead vocal', 'choir responses', 'piano', 'organ', 'bass', 'drums'], harmony: 'traditional gospel movement with a prepared cadence into the final refrain', groove: 'compound gospel pulse with clear choir response spaces', lyric: 'Write complete original lyrics with a concrete story, call-and-response, and a final refrain variation.', ending: 'Resolve choir and band together after the full final refrain.' },
    { styleVariant: 'contemporary gospel', title: 'Morning Volunteer List', premise: 'A volunteer coordinator welcomes new people after a neighborhood food pantry reopens.', bpm: 92, meter: '4/4', key: 'E major', form: 'verse_chorus', roles: ['lead vocal', 'choir', 'piano', 'synth pad', 'bass', 'drums'], harmony: 'contemporary gospel chords with a clear bridge lift and stable tonic close', groove: 'modern gospel backbeat with syncopated keys and choir accents', lyric: 'Write complete original lyrics with an inviting refrain and varied choir responses.', ending: 'Complete the last refrain and land a coordinated final chord.' }
  ] }),
  exactGroup({ id: 'classical-chamber', name: 'Classical/chamber', family: 'Acoustic/composed', form: 'orchestral', cues: ['Named instrumental parts have independent, playable roles.', 'Motifs and harmonic development follow a clearly stated formal arc.', 'The score completes its cadence or intentionally written suspension.'], groove: 'metered phrasing with articulation and pacing chosen for chamber forces', parts: ['upper melodic instrument', 'inner voice', 'cello or low strings', 'bass support'], harmony: 'voice-led tonal or modal movement with a prepared cadence', variants: [
    { styleVariant: 'string quartet', title: 'The Conservatory Room', premise: 'Four musicians rehearse in a small conservatory room before a retiring teacher’s final class.', bpm: 88, meter: '3/4', key: 'G major', form: 'orchestral', roles: ['first violin', 'second violin', 'viola', 'cello'], harmony: 'classical voice-leading with a contrasting middle theme and complete recapitulation', lyricMode: 'instrumental', lyric: 'Instrumental chamber score; give all four string parts independent, playable lines.', ending: 'Return to the opening theme and complete a clear tonic cadence.' },
    { styleVariant: 'small wind chamber', title: 'The Conservatory Courtyard', premise: 'A small group of students carries instruments outside when the practice rooms close for maintenance.', bpm: 104, meter: '2/4', key: 'D minor', form: 'orchestral', roles: ['flute', 'oboe', 'clarinet', 'bassoon'], harmony: 'modal classical writing with independent counterpoint and a full close', lyricMode: 'instrumental', lyric: 'Instrumental chamber score; distinguish the wind roles and avoid doubling every line.', ending: 'Resolve the developed theme with an intentional final chord and rest.' }
  ] }),
  exactGroup({ id: 'orchestral-cinematic', name: 'Orchestral/cinematic', family: 'Acoustic/composed', form: 'orchestral', cues: ['Distinct sections and instrumental roles create a complete narrative arc.', 'Themes return with development rather than copy-paste repetition.', 'The climax is prepared and followed by a written coda or cadence.'], groove: 'measured orchestral pulse with planned dynamic and textural growth', parts: ['strings', 'low strings or bass', 'woodwind voice', 'brass voice', 'percussion'], harmony: 'tonal or modal arc with a prepared climax and final arrival', variants: [
    { styleVariant: 'suspense score', title: 'The Last Inspection', premise: 'A bridge inspector checks the final support before the storm arrives.', bpm: 72, meter: '4/4', key: 'D minor', form: 'orchestral', roles: ['low strings', 'viola ostinato', 'horn', 'timpani', 'high string motif'], harmony: 'slow minor build with a controlled dissonant peak and resolved coda', lyricMode: 'instrumental', lyric: 'Instrumental score; develop the opening motif through tension and a complete final arrival.', ending: 'Resolve the opening motif in the final coda and end after a written sustain.' },
    { styleVariant: 'adventure theme', title: 'The Ferry Leaves at Dawn', premise: 'A rescue crew crosses a channel to deliver supplies before a remote clinic closes.', bpm: 116, meter: '6/8', key: 'C major', form: 'orchestral', roles: ['strings', 'woodwinds', 'horns', 'trumpets', 'low percussion'], harmony: 'bright tonal theme with a contrasting middle and full recapitulation', lyricMode: 'instrumental', lyric: 'Instrumental score; assign the main theme across sections and develop a countermelody.', ending: 'Bring the full theme back for a complete final cadence and coda.' }
  ] }),
  exactGroup({ id: 'experimental-noise', name: 'Experimental/noise', family: 'Acoustic/composed', form: 'ambient', cues: ['The chosen extended technique, noise source, or unusual structure is specified as musical material.', 'Contrast and recurrence make the experimental form intelligible across its full duration.', 'The work has an intentional ending, even when its final sound remains unresolved.'], groove: 'free, irregular, or process-based timing as explicitly planned', parts: ['noise source or extended-technique instrument', 'contrasting texture', 'low-frequency or resonance role', 'optional pulse layer'], harmony: 'noise, spectral, or nonfunctional organization with a clearly described trajectory', variants: [
    { styleVariant: 'prepared-object ensemble', title: 'Tools After Closing', premise: 'A workshop crew puts tools away after a long shift while metal objects ring and decay in the room.', bpm: 68, meter: '5/4', key: 'non-tonal', form: 'ambient', roles: ['prepared piano', 'metallic percussion', 'bowed object drone', 'low resonant drum'], harmony: 'nonfunctional resonance with a gradual move from dense clusters to open intervals', lyricMode: 'instrumental', lyric: 'Instrumental experimental score; use repeated object gestures and clearly notated rests.', ending: 'Let the last resonant gesture decay within a written final section, then stop.' },
    { styleVariant: 'noise-rock texture', title: 'Ventilation Test Pattern', premise: 'A building technician records the uneven vibration of a ventilation system before replacing a damaged fan.', bpm: 112, meter: '4/4', key: 'D tonal center', form: 'verse_chorus', roles: ['distorted guitar', 'feedback texture', 'bass', 'drums', 'voice or noise source'], harmony: 'drone-centered movement with bounded noise peaks and a stable final pitch', lyricMode: 'instrumental', lyric: 'Instrumental; compose recurring noise gestures with clear transitions and a full final section.', ending: 'Return to the opening drone, resolve its beating, and stop together.' }
  ] }),
  exactGroup({ id: 'reggae-dub', name: 'Reggae/dub', family: 'Regional/rhythmic', form: 'reggae', cues: ['Offbeat skank and bass groove remain distinct, stable, and countable.', 'One-drop, steppers, or another stated reggae pulse is represented explicitly.', 'Dub space and effects are arranged around, not substituted for, the planned ending.'], groove: 'one-drop or steppers pulse with offbeat skank and bass-led movement', parts: ['bass', 'drums', 'offbeat guitar or keys', 'organ bubble or dub chord', 'optional vocal'], harmony: 'short cyclic progression with a clear refrain and final tonic or deliberate suspension', variants: [fromLegacy('roots-reggae', 0, 'roots reggae one-drop'), fromLegacy('roots-reggae', 1, 'dub reggae')] }),
  exactGroup({ id: 'dancehall', name: 'Dancehall', family: 'Regional/rhythmic', form: 'reggae', cues: ['The riddim has a distinct, repeatable syncopated identity.', 'Bass, drum, and vocal phrasing leave deliberate space for the dancehall pocket.', 'Hooks and section changes develop over the full song and end intentionally.'], groove: 'syncopated dancehall riddim with a clear low-end pulse', parts: ['lead vocal or deejay', 'kick/snare', 'sub bass', 'syncopated keys or synth', 'optional response vocal'], harmony: 'short minor or major loop with a planned hook contrast', variants: [
    { styleVariant: 'classic dancehall', title: 'Soundcheck at the Yard', premise: 'A neighborhood sound crew tests speakers before a community dance fundraiser.', bpm: 98, meter: '4/4', key: 'G minor', form: 'reggae', groove: 'lean digital dancehall riddim with syncopated kick and clipped snare', roles: ['deejay vocal', 'sub bass', 'digital drums', 'short keyboard stab', 'response voice'], harmony: 'one-chord minor riddim with a brief lifted hook turn', lyric: 'Write complete original lyrics with a chantable refrain and bar-aware deejay phrasing.', ending: 'Complete the final hook, leave a one-bar riddim tag, and stop cleanly.' },
    { styleVariant: 'modern dancehall', title: 'The Block Party Permit', premise: 'Residents complete the final permit steps for a block party after months of planning.', bpm: 104, meter: '4/4', key: 'A minor', form: 'verse_chorus', groove: 'modern syncopated riddim with half-time dropouts and melodic sub movement', roles: ['lead vocal', 'sub bass', 'programmed drums', 'synth chord', 'backing hook'], harmony: 'minor loop with a more open bridge and resolved final refrain', lyric: 'Write complete original lyrics with a compact hook and conversational verses.', ending: 'Resolve the last refrain with a full-band stop after a measured tag.' }
  ] }),
  exactGroup({ id: 'salsa-son', name: 'Salsa/son', family: 'Regional/rhythmic', form: 'salsa', cues: ['Clave orientation and percussion roles are explicit and sustained.', 'Bass tumbao and piano or guitar patterns support the clave rather than obscuring it.', 'Verse, coro, montuno, breaks, and coda fit complete phrase lengths.'], groove: 'stated son or salsa clave with tumbao and interlocking percussion', parts: ['lead vocal', 'coro responses', 'bass tumbao', 'clave or percussion', 'piano or guitar', 'optional horns'], harmony: 'cyclic major/minor pattern with clear coro cadences and coda', variants: [
    { styleVariant: 'son cubano', title: 'Market Gate Opening', premise: 'Market vendors open the repaired covered hall and welcome back the neighbors who kept it running.', bpm: 102, meter: '4/4', key: 'C major', form: 'salsa', groove: 'son clave with tumbao bass, guitar/piano support, and vocal response', roles: ['lead vocal', 'coro', 'bass tumbao', 'tres or piano', 'bongos', 'clave'], harmony: 'simple son cycle with clear tonic returns and a complete coda', lyric: 'Write complete original Spanish-language lyrics only if requested; otherwise write in English with son call-and-response.', ending: 'Complete the last coro and resolve after a full clave-aligned coda.' },
    { styleVariant: 'salsa dura', title: 'Night Shift at the Produce Hall', premise: 'A delivery crew clears the produce hall after its busiest evening of the year.', bpm: 116, meter: '4/4', key: 'F major', form: 'salsa', groove: 'driving salsa clave with tumbao, congas, timbales, and brass punctuation', roles: ['lead vocal', 'coro responses', 'bass tumbao', 'congas', 'timbales', 'piano', 'horns'], harmony: 'cyclic salsa movement with selective extensions and strong coro arrivals', lyric: 'Write complete original lyrics with a narrative verse, coro, and montuno responses.', ending: 'Finish the full final coro, execute the written mambo tag, and close on the tonic.' }
  ] }),
  exactGroup({ id: 'bossa-samba', name: 'Bossa/samba', family: 'Regional/rhythmic', form: 'roots', cues: ['The stated Brazilian rhythmic pattern is represented in the accompaniment roles.', 'Bass, percussion, and chordal pulse interlock without losing the phrase grid.', 'The melody and form develop through complete sections and a written cadence.'], groove: 'bossa nova guitar pulse or samba percussion ensemble, selected per variant', parts: ['lead vocal or melody instrument', 'guitar or piano', 'bass', 'Brazilian percussion', 'optional flute or strings'], harmony: 'Brazilian tonal color with clear phrase resolution and a complete coda', variants: [
    { styleVariant: 'bossa nova', title: 'Window Above the Bakery', premise: 'A baker opens before dawn while a neighbor upstairs practices the same melody each morning.', bpm: 112, meter: '4/4', key: 'F major', form: 'roots', groove: 'quiet bossa guitar syncopation with soft percussion and a relaxed bass line', roles: ['lead vocal', 'nylon-string guitar', 'bass', 'soft percussion', 'optional flute'], harmony: 'warm extended chords with smooth voice-leading and a resolved final phrase', lyric: 'Write complete original lyrics with understated images and natural syncopated phrasing.', ending: 'Return to the opening melodic phrase and close on a complete tonic cadence.' },
    { styleVariant: 'samba', title: 'Courtyard Rehearsal', premise: 'A community percussion group rehearses outdoors before a neighborhood celebration.', bpm: 108, meter: '2/4', key: 'D major', form: 'roots', groove: 'samba pulse with layered surdo, tamborim, shaker, and syncopated bass', roles: ['lead vocal or melody', 'surdo', 'tamborim', 'shaker', 'bass', 'guitar'], harmony: 'bright repeating progression with a contrasting bridge and full coda', lyric: 'Write complete original lyrics with a memorable refrain and percussion response space.', ending: 'Complete the final refrain and finish on a coordinated ensemble cadence.' }
  ] }),
  exactGroup({ id: 'reggaeton', name: 'Reggaeton', family: 'Regional/rhythmic', form: 'verse_chorus', cues: ['The dembow pattern is recognizable and consistent through the core groove.', 'Bass, vocal phrasing, and syncopated percussion work with the dembow pocket.', 'The arrangement moves through complete sections and has a written ending.'], groove: 'dembow-driven pulse with a distinct kick/snare relationship', parts: ['lead vocal or rap', 'dembow drums', 'sub bass', 'synth or guitar hook', 'backing vocal'], harmony: 'compact loop with a clear tonal center and planned chorus lift', variants: [
    { styleVariant: 'classic dembow', title: 'Corner Store Reopens', premise: 'A neighborhood corner store reopens after repairs and the regulars gather outside.', bpm: 94, meter: '4/4', key: 'C minor', form: 'verse_chorus', groove: 'sparse dembow with direct bass hits and uncluttered vocal space', roles: ['lead vocal', 'dembow drums', 'sub bass', 'short synth stab', 'response voice'], harmony: 'two-chord minor loop with a clear hook arrival', lyric: 'Write complete original lyrics with concise verse phrasing and a repeated hook.', ending: 'Finish the final hook, repeat the instrumental motif once, and stop cleanly.' },
    { styleVariant: 'melodic reggaeton', title: 'The Weekend Route', premise: 'Friends plan a weekend trip on the same bus route they use for work.', bpm: 100, meter: '4/4', key: 'A minor', form: 'verse_chorus', groove: 'melodic dembow with syncopated sub-bass and an answering keyboard hook', roles: ['lead vocal', 'dembow drums', 'sub bass', 'keyboard hook', 'backing vocals'], harmony: 'minor progression with a brighter chorus color and complete cadence', lyric: 'Write complete original lyrics with a singable hook, distinct verses, and a short bridge.', ending: 'Return to the hook and complete a written instrumental tag.' }
  ] }),
  exactGroup({ id: 'afrobeat-african-pop', name: 'Afrobeat/African pop', family: 'Regional/rhythmic', form: 'verse_chorus', cues: ['Interlocking rhythmic parts carry the groove rather than a single generic drum loop.', 'Bass, guitar, percussion, and vocal patterns have distinct complementary roles.', 'The form develops through complete verses and refrain with an intentional ending.'], groove: 'interlocking African rhythmic parts with a steady danceable pulse', parts: ['lead vocal', 'bass', 'guitar or keys', 'hand percussion', 'drum kit', 'response vocals'], harmony: 'repeating tonal center with melodic call-and-response and a complete cadence', variants: [
    { styleVariant: 'Afrobeat', title: 'Water Committee Meeting', premise: 'A town water committee completes a new well project and celebrates the volunteers.', bpm: 108, meter: '4/4', key: 'G mixolydian', form: 'verse_chorus', groove: 'long-form interlocking guitar ostinatos, layered percussion, and steady bass', roles: ['lead vocal', 'response vocals', 'bass', 'two interlocking guitars', 'horns', 'drums', 'percussion'], harmony: 'modal vamp with arranged horn responses and a complete final return', lyric: 'Write complete original lyrics with a narrative verse and repeated community response.', ending: 'Return to the main vamp, complete the horn response, and stop together.' },
    { styleVariant: 'African pop', title: 'First Bus to the Coast', premise: 'A family boards the first bus to visit relatives after a long repair to the coastal road.', bpm: 116, meter: '4/4', key: 'D major', form: 'verse_chorus', groove: 'bright syncopated guitar, layered hand percussion, and melodic bass', roles: ['lead vocal', 'backing responses', 'guitar', 'keys', 'bass', 'drums', 'percussion'], harmony: 'bright loop with a distinct bridge lift and final refrain cadence', lyric: 'Write complete original lyrics with a clear story and a melodic repeated refrain.', ending: 'Complete the final refrain and close with a short instrumental response.' }
  ] }),
  exactGroup({ id: 'south-asian-pop', name: 'South Asian pop', family: 'Regional/rhythmic', form: 'verse_chorus', cues: ['Melodic ornament and rhythmic cycle are specified as intentional musical choices.', 'Percussion, bass, and melodic accompaniment retain distinct roles.', 'The arrangement develops through a complete refrain and written final cadence.'], groove: 'South Asian rhythmic feel selected for the prompt with clear subdivision and phrase cycles', parts: ['lead vocal', 'tabla or hand percussion', 'bass', 'harmonic keyboard or strings', 'melodic response instrument'], harmony: 'tonal or modal center supporting a memorable melody and complete refrain', variants: [
    { styleVariant: 'contemporary Bollywood pop', title: 'The Festival Lights Return', premise: 'A family prepares a courtyard for a festival after the neighborhood power is restored.', bpm: 108, meter: '4/4', key: 'D major', form: 'verse_chorus', groove: 'contemporary pop backbeat joined by tabla and dhol accents', roles: ['lead vocal', 'backing vocals', 'tabla', 'dhol', 'bass', 'keys', 'strings'], harmony: 'cinematic tonal progression with a rising pre-chorus and resolved refrain', lyric: 'Write complete original lyrics with a memorable refrain and syllables that fit the rhythm.', ending: 'Return to the refrain, complete the final melodic response, and cadence together.' },
    { styleVariant: 'South Asian acoustic pop', title: 'Letters from the Courtyard', premise: 'A student returns home and reads family letters while helping prepare a small courtyard garden.', bpm: 92, meter: '6/8', key: 'E minor', form: 'roots', groove: 'gentle compound pulse with tabla and acoustic strings', roles: ['lead vocal', 'acoustic guitar', 'tabla', 'harmonium or keys', 'cello', 'bass'], harmony: 'modal color around a clear home tone with a final resolved cadence', lyric: 'Write complete original lyrics with intimate imagery and a refrain that returns with variation.', ending: 'Resolve the last vocal phrase and write a short acoustic coda.' }
  ] }),
  exactGroup({ id: 'middle-eastern-pop', name: 'Middle Eastern pop', family: 'Regional/rhythmic', form: 'verse_chorus', cues: ['The melodic mode, ornament, and rhythmic feel are specified rather than genericized.', 'Melodic leads and percussion have clear arranged roles across sections.', 'The composition preserves its rhythmic cycle through a complete refrain and coda.'], groove: 'regional pop pulse chosen for the brief with clear percussion subdivision', parts: ['lead vocal or melodic lead', 'oud, qanun, or keyboard', 'bass', 'darbuka or frame drum', 'string or synth support'], harmony: 'modal or tonal center supporting a distinctive melody and intentional cadence', variants: [
    { styleVariant: 'Arabic pop', title: 'The Courtyard Radio', premise: 'A family repairs an old radio and hears a song from the neighborhood market.', bpm: 102, meter: '4/4', key: 'D Hijaz', form: 'verse_chorus', groove: 'steady regional pop pulse with darbuka accents and a melodic bass line', roles: ['lead vocal', 'oud or keyboard', 'bass', 'darbuka', 'strings', 'backing responses'], harmony: 'Hijaz-inflected melodic center with a clear refrain and resolved coda', lyric: 'Write complete original lyrics in the requested language with a repeated melodic refrain.', ending: 'Complete the final refrain and let the lead instrument answer before the cadence.' },
    { styleVariant: 'modern Levantine pop', title: 'Lanterns by the Water', premise: 'Friends set lanterns along the waterfront after the evening ferry returns.', bpm: 116, meter: '4/4', key: 'A minor', form: 'verse_chorus', groove: 'modern pop backbeat with darbuka fills and syncopated string accents', roles: ['lead vocal', 'synth bass', 'darbuka', 'keys', 'strings', 'backing vocals'], harmony: 'minor pop progression colored by modal turns and a complete chorus resolution', lyric: 'Write complete original lyrics in the requested language with clean phrase endings and a singable hook.', ending: 'Return to the hook, complete the instrumental response, and finish on the home chord.' }
  ] })
];

const hybridCases = [
  { id: 'metal-hip-hop', name: 'Groove metal + boom-bap hip-hop', primary: 'groove metal riffing', supporting: 'boom-bap bar pocket', cues: ['Keep the low guitar/bass riff as the structural anchor.', 'Keep rap phrasing aligned to a clear bar grid and preserve breath space.', 'Do not replace the band groove with a generic trap beat.'], title: 'Underpass Assembly', premise: 'Night-shift neighbors organize a safe route beneath a closed rail crossing.', bpm: 96, meter: '4/4', key: 'C minor', form: 'hip_hop', roles: ['lead rap vocal', 'low-tuned guitar', 'bass', 'drums', 'sampled keys'], harmony: 'riff-centered minor vamp with a short contrasting hook', lyric: 'Write complete original rap lyrics with a repeated hook and bar-aligned verses.', ending: 'Bring the opening riff back under the final hook and stop together.' },
  { id: 'dream-post-punk', name: 'Dream pop + post-punk', primary: 'post-punk bass ostinato and controlled pulse', supporting: 'dream-pop sustained guitar atmosphere', cues: ['The bass ostinato remains audible and countable.', 'Sustained textures create depth without burying the melody.', 'The form has an intentional final cadence rather than an endless wash.'], title: 'Empty Swimming Pool', premise: 'Two friends revisit a drained neighborhood pool before it is converted into a garden.', bpm: 112, meter: '4/4', key: 'E minor', form: 'verse_chorus', roles: ['lead vocal', 'prominent bass', 'drums', 'sustained electric guitar', 'soft keys'], harmony: 'modal ostinato with a softened but clear chorus arrival', lyric: 'Write complete original lyrics with concrete images and a restrained vocal delivery.', ending: 'Return to the bass motif and resolve the final section.' },
  { id: 'country-alt-rock', name: 'Country / Americana + alternative rock', primary: 'story-led roots lyric and acoustic role', supporting: 'alternative-rock dynamic build', cues: ['The narrator and place details remain central.', 'Electric guitar adds a planned dynamic arc without erasing the roots feel.', 'The final refrain resolves the story, not just the volume.'], title: 'County Road Detour', premise: 'A driver takes a detour to help a former friend whose truck has broken down near a closed quarry.', bpm: 100, meter: '4/4', key: 'G major', form: 'roots', roles: ['lead vocal', 'acoustic guitar', 'electric guitar', 'bass', 'drums', 'pedal steel'], harmony: 'roots progression with one darker borrowed chord in the bridge', lyric: 'Write complete original narrative lyrics with a singable refrain and distinct bridge turn.', ending: 'Resolve the story in the final refrain and close with a band cadence.' },
  { id: 'neo-soul-jazz-fusion', name: 'Neo-soul + jazz fusion', primary: 'warm vocal-forward neo-soul pocket', supporting: 'jazz-fusion chord color and instrumental exchange', cues: ['The vocal remains the main identity through the fusion passage.', 'Extended harmony has smooth voice-leading and a discernible tonal home.', 'Solo space is bounded and the head returns.'], title: 'Room Tone Check', premise: 'A small recording crew learns to make room for each person’s idea during a late session.', bpm: 88, meter: '4/4', key: 'E-flat major', form: 'jazz', roles: ['lead vocal', 'electric piano', 'electric bass', 'drums', 'guitar', 'saxophone'], harmony: 'extended major/minor colors with a clear refrain and head reprise', lyric: 'Write complete original lyrics with close verses and a short repeated refrain.', ending: 'Return to the vocal head and resolve with a short band coda.' },
  { id: 'roots-reggae-dub-techno', name: 'Roots reggae + dub techno', primary: 'roots-reggae one-drop and offbeat skank', supporting: 'dub-techno chord echo and spacious transitions', cues: ['One-drop stays distinct from the echo treatment.', 'The bass remains the rhythmic and melodic anchor.', 'Delay is a compositional texture, not a replacement for a planned ending.'], title: 'Harbor Light Relay', premise: 'A harbor crew passes a signal from one dock to the next during a fog warning.', bpm: 80, meter: '4/4', key: 'A minor', form: 'reggae', roles: ['lead vocal', 'bass', 'one-drop drums', 'offbeat keys', 'dub chord stab', 'percussion'], harmony: 'cyclic minor progression with a clear vocal refrain and dub break', lyric: 'Write complete original lyrics with short phrases and call-and-response space.', ending: 'Resolve the refrain, then use a measured dub outro that ends on the tonic.' },
  { id: 'salsa-jazz', name: 'Salsa / son + jazz', primary: 'salsa/son clave and tumbao', supporting: 'jazz harmonic color in bounded instrumental passages', cues: ['Clave alignment and percussion roles remain explicit throughout.', 'Bass tumbao supports the clave rather than obscuring it.', 'Jazz chords occur as planned color; the coro and montuno remain clear.'], title: 'Market Stall Orchestra', premise: 'Vendors reopen a covered market after repairs and celebrate the people who kept it operating.', bpm: 104, meter: '4/4', key: 'C major', form: 'salsa', roles: ['lead vocal', 'coro responses', 'bass tumbao', 'congas', 'timbales', 'piano', 'horn section'], harmony: 'salsa cycle with selective jazz extensions and a clear cadence into each coro', lyric: 'Write complete original lyrics with clear verse/coro alternation and response lines.', ending: 'Complete the final coro, resolve the coda, and do not truncate the clave cycle.' },
  { id: 'gospel-orchestral', name: 'Gospel + orchestral / cinematic', primary: 'gospel call-and-response and choir build', supporting: 'orchestral theme, countermelody, and dynamic arc', cues: ['Choir responses remain structurally and lyrically legible.', 'Orchestral parts have independent roles and support the vocal arc.', 'The climax is prepared and followed by a complete cadence.'], title: 'Open the Community Hall', premise: 'A neighborhood restores a closed community hall and holds its first gathering there.', bpm: 76, meter: '6/8', key: 'B-flat major', form: 'gospel', roles: ['lead vocal', 'choir', 'piano', 'strings', 'bass', 'drums', 'brass'], harmony: 'gospel cadences with a planned orchestral lift and final tonic resolution', lyric: 'Write complete original lyrics with a clear story, choir responses, and a final refrain variation.', ending: 'Resolve the choir and orchestra together after the final refrain.' },
  { id: 'pop-punk-synth-pop', name: 'Pop-punk + synth-pop', primary: 'pop-punk band propulsion and sung hook', supporting: 'synth-pop pulse and melodic counterline', cues: ['Live-feeling guitar/bass/drum drive remains primary.', 'Synth layers punctuate the hook rather than replacing the band.', 'The chorus is singable and the ending is fully composed.'], title: 'Practice Room Neon', premise: 'A band finishes a late rehearsal and decides to enter a local showcase despite being nervous.', bpm: 164, meter: '4/4', key: 'D major', form: 'punk', roles: ['lead vocal', 'rhythm guitar', 'lead guitar', 'bass', 'drums', 'pulsing synth'], harmony: 'bright pop-punk progression with a synth countermelody in the final chorus', lyric: 'Write complete original lyrics with an energetic refrain and a believable verse story.', ending: 'Close with a final band hit after a short synth-and-guitar tag.' }
];

const stressCases = [
  { id: 'polyphony', name: 'Polyphony stress: independent overlapping melodic voices', style: 'Chamber pop with independent simultaneous melodic lines', criteria: ['Write two or more simultaneously active pitched voices with independent contours.', 'Keep each voice rhythmically coherent and separately editable.', 'Let the counterline answer or develop the lead rather than double it throughout.'], title: 'Two Windows at Dusk', premise: 'Two neighbors prepare separate rooms for the same community gathering and hear each other through open windows.', bpm: 92, meter: '4/4', form: 'verse_chorus', roles: ['lead vocal', 'piano', 'melodic bass', 'violin counterline'], harmony: 'clear tonal center with a counterline that creates purposeful suspensions and resolutions', lyric: 'Write complete original lyrics with a distinct chorus hook.', ending: 'Let the counterline resolve with the final vocal phrase and a measured coda.', stressCheck: 'polyphony' },
  { id: 'tuplets-swing', name: 'Tuplets and swing stress: triplet subdivision in editable parts', style: 'Swing jazz with explicit triplet subdivision and a complete head', criteria: ['Use structurally valid triplet groups in editable event data.', 'Represent a consistent swing relationship and retain its groove map.', 'Keep the melody, accompaniment, and ending aligned to the triplet pocket.'], title: 'Clockmaker’s Lunch Break', premise: 'A clock repairer closes the shop for lunch and improvises a tune from the ticking clocks.', bpm: 132, meter: '4/4', form: 'jazz', roles: ['lead saxophone', 'piano', 'bass', 'swing drums'], harmony: 'a blues-inflected jazz progression with a clear return to the head', lyricMode: 'instrumental', lyric: 'Instrumental only; compose a head, bounded solos, and a complete head reprise.', ending: 'Return to the head, complete the final cadence, and stop together.', stressCheck: 'tuplets-swing' },
  { id: 'combined-meter-tempo', name: 'Combined map stress: changing meter and tempo at section boundaries', style: 'Progressive rock with coordinated meter and tempo changes', criteria: ['Place all meter and tempo changes at the specified bar boundaries.', 'Keep every section a complete number of its active meter bars.', 'Make changes support phrase shape and end in the final section’s meter and tempo.'], title: 'Switchyard at First Light', premise: 'A signal crew coordinates a track change before the first commuter train arrives.', bpm: 104, meter: '5/4 opening, 4/4 refrain, 7/8 bridge with a final 4/4 coda', tempoMap: [{ firstBar: 1, bpm: 104 }, { firstBar: 17, bpm: 112 }, { firstBar: 33, bpm: 96 }], meterMap: [{ firstBar: 1, meter: '5/4' }, { firstBar: 9, meter: '4/4' }, { firstBar: 17, meter: '7/8' }, { firstBar: 25, meter: '4/4' }, { firstBar: 33, meter: '4/4' }], sectionPlan: [['Intro', 4], ['Verse 1', 4], ['Chorus 1', 8], ['Bridge', 8], ['Final chorus', 8], ['Coda', 8]], roles: ['lead guitar', 'rhythm guitar', 'bass', 'drums', 'synth texture'], harmony: 'riff-centered tonal progression with an altered bridge and complete return', lyric: 'Write complete original lyrics with phrases that fit the changing bar lengths.', ending: 'Resolve the final 4/4 coda with a coordinated stop.', stressCheck: 'combined-meter-tempo' },
  { id: 'percussion-only', name: 'Percussion-only stress: pitched and lyric material excluded', style: 'Instrumental percussion ensemble, no pitched or vocal parts', criteria: ['Use percussion roles and percussion events only.', 'Create full-form contrast through rhythm, orchestration, and density.', 'Finish with a written rhythmic ending rather than a cut or fade.'], title: 'The Bridge Crew Signals', premise: 'A bridge maintenance crew communicates a safe handoff through a sequence of work signals.', bpm: 116, meter: '7/8', form: 'ambient', roles: ['low tom', 'frame drum', 'metallic percussion', 'shaker', 'large drum'], harmony: 'not applicable; use rhythm and timbre as the organizing material', lyricMode: 'instrumental', lyric: 'Percussion only. No pitched instruments, vocals, chants, or lyrics.', ending: 'Build to one coordinated final ensemble accent followed by a full-bar decay/rest.', stressCheck: 'percussion-only' },
  { id: 'repeated-occurrence-variation', name: 'Repeated occurrence stress: same chorus returns with a written variation', style: 'Indie rock with recurring chorus identity and a distinct final variation', criteria: ['Preserve three separately identified chorus occurrences in order.', 'Keep the recurring hook recognizable while giving the final occurrence a planned variation.', 'Retain full occurrence timing and editable material through save and recovery.'], title: 'The Route We Took', premise: 'Friends revisit the route they took to a closed neighborhood theater and decide to volunteer at its reopening.', bpm: 108, meter: '4/4', form: 'verse_chorus', roles: ['lead vocal', 'electric guitar', 'bass', 'drums', 'organ'], harmony: 'stable recurring chorus with a bridge that prepares a changed final perspective', lyric: 'Write complete original lyrics with a recurring chorus and an explicitly varied final refrain.', ending: 'Complete the varied final chorus and close with a written band cadence.', stressCheck: 'repeated-occurrence-variation', sectionPlan: [['Intro', 4], ['Verse 1', 8], ['Chorus', 8], ['Verse 2', 8], ['Chorus', 8], ['Bridge', 8], ['Chorus variation', 8], ['Outro', 4]] },
  { id: 'vocal-placement', name: 'Vocal placement stress: exact lyric spans across occurrences', style: 'Singer-songwriter arrangement with complete, mapped vocal text', criteria: ['Place every supplied lyric character span exactly once and within its named occurrence.', 'Keep vocal events and lyric placements aligned to the vocal part and complete song timeline.', 'Preserve all source words, line order, and section assignments.'], title: 'Notes Left on the Table', premise: 'A sibling sorts the handwritten reminders left behind while preparing a family kitchen for a move.', bpm: 84, meter: '6/8', form: 'roots', roles: ['lead vocal', 'acoustic guitar', 'piano', 'bass', 'brush drums'], harmony: 'gentle diatonic movement with a clear bridge turn and final cadence', lyric: 'Write complete original lyrics with short lines, a repeated refrain, and natural rests between phrases.', ending: 'Finish the last sung phrase before a complete instrumental resolution.', stressCheck: 'vocal-placement' },
  { id: 'exact-source-preservation', name: 'Exact source stress: preserve supplied lyrics and notation references', style: 'Groove metal guided by supplied lyric and exact ABC/MIDI source fixtures', criteria: ['Preserve supplied lyric text byte-for-byte with its SHA-256 and source identity.', 'Preserve exact ABC/MIDI source material as immutable references; do not claim generated notes are exact unless the user marks them as protected.', 'Keep reference provenance and exact lyric placements intact through save and recovery.'], title: 'Four Bars in C', premise: 'Build a complete arrangement around a deliberately small, known lyric-and-score fixture while keeping every supplied source item traceable.', bpm: 120, meter: '4/4', form: 'verse_chorus', roles: ['lead vocal', 'low-tuned guitar', 'bass', 'drums'], harmony: 'preserve the exact supplied four-bar C-major score fixture and make any surrounding harmony an explicit arrangement choice', lyric: 'Use the attached exact lyric fixture without rewriting, correcting, omitting, or reordering text.', ending: 'Preserve exact source material and provide a complete intentional ending after the full form.', stressCheck: 'exact-source-preservation', lyricMode: 'vocal', sourceFixtureId: 'phase-a-known-source-fixtures-v1', sourceFixtureRequirements: ['lyrics', 'abc', 'midi'] },
  { id: 'ending-behavior', name: 'Ending behavior stress: resolve the whole final phrase intentionally', style: 'Ambient electronic composition with a fully written ending', criteria: ['Write the ending as events in the final occurrence through the exact composition boundary.', 'Realize the approved ending intent in authored material, including the specified resolution or final silence.', 'Do not use a renderer fade, truncated event, or missing span as a substitute for an ending.'], title: 'When the Pumps Stop', premise: 'A plant operator walks the final inspection after shutting down a water pump system for the season.', bpm: 72, meter: '4/4', form: 'ambient', roles: ['sustained synth', 'low drone', 'soft percussion', 'bass clarinet'], harmony: 'slowly release dissonance into a clear final tonal arrival', lyricMode: 'instrumental', lyric: 'Instrumental only. Develop the opening sonority and bring it to a deliberate close.', ending: 'Resolve the suspended opening sonority, sustain it for a full bar, then leave a measured two-beat silence at the end.', stressCheck: 'ending-behavior' }
];

function makeBrief({ id, name, family, coverageGroup, cues, groove, parts, harmony, form }, variant, variantIndex) {
  const requestedStyle = variant.styleVariant ? `${name} (${variant.styleVariant})` : name;
  const formRows = variant.sectionPlan || forms[variant.form || form][variant.formIndex ?? variantIndex];
  let nextBar = 1;
  const sectionPlan = formRows.map(([section, bars], index) => {
    const row = { order: index + 1, section, firstBar: nextBar, bars };
    nextBar += bars;
    return row;
  });
  const tempoMap = variant.tempoMap || [{ firstBar: 1, bpm: variant.bpm }];
  const meterMap = variant.meterMap || [{ firstBar: 1, meter: variant.meter }];
  const lyricMode = variant.lyricMode || 'vocal';
  const lyricInstruction = lyricMode === 'instrumental'
    ? 'Instrumental only; write no lyrics, vocal parts, chants, or implied singer.'
    : (variant.lyric || 'Write complete, original lyrics for every vocal section; do not use placeholders or omit a planned verse.');
  const styleCriteria = cues;
  const criteriaBlock = styleCriteria.map((cue) => '- ' + cue).join('\n');
  const formBlock = sectionPlan.map((row) => row.order + '. ' + row.section + ' (' + row.bars + ' bars)').join('\n');
  const brief = [
    'Create one complete, original, editable song composition. This is not a riff, loop, sketch, or partial excerpt.',
    'Requested named style: ' + requestedStyle + '. Family: ' + family + '.',
    'Title: ' + variant.title + '.',
    'Story and emotional movement: ' + variant.premise,
    'Tempo: ' + variant.bpm + ' BPM. Meter: ' + variant.meter + '. Key or tonal center: ' + variant.key + '.',
    'Tempo map: ' + tempoMap.map((point) => 'bar ' + point.firstBar + ' at ' + point.bpm + ' BPM').join('; ') + '.',
    'Meter map: ' + meterMap.map((point) => 'bar ' + point.firstBar + ' in ' + point.meter).join('; ') + '.',
    'Ordered full-song form, with bar counts:',
    formBlock,
    'Required parts: ' + (variant.roles || parts).join(', ') + '.',
    'Groove direction: ' + (variant.groove || groove) + '.',
    'Harmony direction: ' + (variant.harmony || harmony) + '.',
    'Lyrics direction: ' + lyricInstruction,
    'Ending: ' + variant.ending + '.',
    'Style-specific acceptance cues:',
    criteriaBlock,
    'Preserve all requested parts and sections in an editable composition, give repeated sections intentional recurrence, cover the complete form, and do not silently substitute a generic style.'
  ].join('\n');
  return {
    caseId: 'style-' + id + '-' + (variantIndex + 1),
    caseKind: 'named-style',
    styleId: id,
    styleName: name,
    coverageGroup: coverageGroup || family,
    family,
    variation: variant.styleVariant || (variantIndex === 0 ? 'archetype' : 'contrast'),
    title: variant.title,
    brief,
    requestedStyle,
    distinguishingCriteria: [...cues],
    objectiveCriteria: {
      tempoBpm: variant.bpm,
      meter: variant.meter,
      tempoMap,
      meterMap,
      keyOrTonalCenter: variant.key,
      sectionPlan,
      requiredParts: [...(variant.roles || parts)],
      lyricsMode: lyricMode,
      lyricInstruction,
      harmonyIntent: variant.harmony || harmony,
      grooveIntent: variant.groove || groove,
      endingIntent: variant.ending,
      minimumBars: sectionPlan.reduce((sum, row) => sum + row.bars, 0)
    }
  };
}

function makeEdgeCase(spec, index) {
  const formRows = spec.sectionPlan || forms[spec.form][spec.formIndex ?? index % 2];
  let nextBar = 1;
  const sectionPlan = formRows.map(([section, bars], order) => {
    const row = { order: order + 1, section, firstBar: nextBar, bars };
    nextBar += bars;
    return row;
  });
  const tempoMap = spec.tempoMap || [{ firstBar: 1, bpm: spec.bpm }];
  const meterMap = spec.meterMap || [{ firstBar: 1, meter: spec.meter }];
  const lyricMode = spec.lyricMode || 'vocal';
  const brief = [
    'Create a complete, original, editable composition for this explicitly requested hybrid. This is a verification prompt, not a restriction on open-ended production requests.',
    'Primary style: ' + spec.primary + '. Supporting style: ' + spec.supporting + '.',
    'Title: ' + spec.title + '.',
    'Story: ' + spec.premise,
    'Tempo: ' + spec.bpm + ' BPM. Meter: ' + spec.meter + '. Key or tonal center: ' + spec.key + '.',
    'Tempo map: ' + tempoMap.map((point) => 'bar ' + point.firstBar + ' at ' + point.bpm + ' BPM').join('; ') + '.',
    'Meter map: ' + meterMap.map((point) => 'bar ' + point.firstBar + ' in ' + point.meter).join('; ') + '.',
    'Full ordered form: ' + sectionPlan.map((row) => row.section + ' (' + row.bars + ' bars)').join(' -> ') + '.',
    'Required parts: ' + spec.roles.join(', ') + '.',
    ...(spec.sourceFixtureId ? [`Exact source fixture set: ${spec.sourceFixtureId}. Load the attached supplied lyrics, ABC, and MIDI as immutable references and preserve their exact identities and hashes.`] : []),
    'Harmony: ' + spec.harmony + '.',
    'Lyrics direction: ' + (spec.lyric || (lyricMode === 'instrumental' ? 'Instrumental only; add no lyrics or vocal roles.' : 'Write complete original lyrics for every vocal section.')),
    'Ending: ' + spec.ending,
    'Distinguishing criteria:\n' + spec.cues.map((cue) => '- ' + cue).join('\n'),
    'Keep primary and supporting traits legible, complete every section, preserve editable part identities, and finish the ending intentionally.'
  ].join('\n');
  return {
    caseId: 'hybrid-' + spec.id,
    caseKind: 'hybrid',
    styleId: null,
    styleName: spec.name,
    family: 'hybrid',
    variation: 'primary-with-support',
    title: spec.title,
    brief,
    requestedStyle: spec.name,
    distinguishingCriteria: [...spec.cues],
    objectiveCriteria: {
      tempoBpm: spec.bpm,
      meter: spec.meter,
      tempoMap,
      meterMap,
      keyOrTonalCenter: spec.key,
      sectionPlan,
      requiredParts: [...spec.roles],
      lyricsMode: lyricMode,
      lyricInstruction: spec.lyric || 'Write complete original lyrics for every vocal section.',
      harmonyIntent: spec.harmony,
      grooveIntent: spec.primary + ' supported by ' + spec.supporting,
      endingIntent: spec.ending,
      minimumBars: sectionPlan.reduce((sum, row) => sum + row.bars, 0)
    }
  };
}

function makeStressCase(spec, index) {
  const formRows = spec.sectionPlan || forms[spec.form][spec.formIndex ?? index % 2];
  let nextBar = 1;
  const sectionPlan = formRows.map(([section, bars], order) => {
    const row = { order: order + 1, section, firstBar: nextBar, bars };
    nextBar += bars;
    return row;
  });
  const tempoMap = spec.tempoMap || [{ firstBar: 1, bpm: spec.bpm }];
  const meterMap = spec.meterMap || [{ firstBar: 1, meter: spec.meter }];
  const lyricMode = spec.lyricMode || 'vocal';
  const brief = [
    'Create a complete, original, editable composition for this bounded stress case. Do not turn the stress condition into a genre restriction.',
    'Requested style: ' + spec.style + '.',
    'Title: ' + spec.title + '.',
    'Story: ' + spec.premise,
    'Tempo and timing: ' + spec.bpm + ' BPM; meter ' + spec.meter + '.',
    'Tempo map: ' + tempoMap.map((point) => 'bar ' + point.firstBar + ' at ' + point.bpm + ' BPM').join('; ') + '.',
    'Meter map: ' + meterMap.map((point) => 'bar ' + point.firstBar + ' in ' + point.meter).join('; ') + '.',
    'Full ordered form: ' + sectionPlan.map((row) => row.section + ' (' + row.bars + ' bars)').join(' -> ') + '.',
    'Required parts: ' + spec.roles.join(', ') + '.',
    'Harmony: ' + spec.harmony + '.',
    'Lyrics direction: ' + (spec.lyric || (lyricMode === 'instrumental' ? 'Instrumental only; add no lyrics or vocal roles.' : 'Write complete original lyrics for all vocal sections.')),
    'Ending: ' + spec.ending,
    'Stress acceptance criteria:\n' + spec.criteria.map((criterion) => '- ' + criterion).join('\n'),
    'Preserve full-form timing and every requested section/part. Save and recover the same editable composition before qualification.'
  ].join('\n');
  return {
    caseId: 'stress-' + spec.id,
    caseKind: 'stress',
    styleId: null,
    styleName: spec.name,
    family: 'stress',
    variation: spec.id,
    title: spec.title,
    brief,
    requestedStyle: spec.style,
    distinguishingCriteria: [...spec.criteria],
    objectiveCriteria: {
      tempoBpm: spec.bpm,
      meter: spec.meter,
      tempoMap,
      meterMap,
      keyOrTonalCenter: spec.key || null,
      sectionPlan,
      requiredParts: [...spec.roles],
      lyricsMode: lyricMode,
      lyricInstruction: spec.lyric || 'Write complete original lyrics for every vocal section.',
      harmonyIntent: spec.harmony,
      grooveIntent: spec.style,
      endingIntent: spec.ending,
      minimumBars: spec.id === 'long-form' ? 128 : sectionPlan.reduce((sum, row) => sum + row.bars, 0),
      stressId: spec.id,
      ...(spec.sourceFixtureRequirements ? { sourceFixtureRequirements: [...spec.sourceFixtureRequirements] } : {})
    },
    ...(spec.sourceFixtureId ? { sourceFixtureId: spec.sourceFixtureId } : {})
  };
}

const styles = namedStyles.map((style) => ({
  styleId: style.id,
  name: style.name,
  family: style.family,
  coverageGroup: style.coverageGroup || style.family,
  distinguishingCriteria: [...style.cues],
  cases: style.variants.map((variant, index) => makeBrief(style, variant, index))
}));

const cases = [
  ...styles.flatMap((style) => style.cases),
  ...hybridCases.map(makeEdgeCase),
  ...stressCases.map(makeStressCase)
];

const catalog = Object.freeze({
  schemaVersion: 1,
  catalogId: 'service-road-phase-a-open-prompt-composition-catalog',
  catalogVersion: '1.0.0',
  title: 'Service Road Phase A open-prompt composition qualification catalog',
  scope: 'Open-prompt production remains unrestricted. This 80-case benchmark samples the approved 32 named-style groups; it is not an exhaustive taxonomy or a genre allowlist.',
  coverageDenominator: Object.freeze([
    Object.freeze({ group: 'Song/band', styles: Object.freeze(['Pop', 'Rock', 'Metal', 'Punk/hardcore', 'Hip-hop/rap', 'Trap', 'R&B/soul', 'Funk']) }),
    Object.freeze({ group: 'Electronic', styles: Object.freeze(['Electronic/dance', 'Synth-pop', 'Disco', 'House', 'Techno', 'Drum & bass', 'Breakbeat', 'Ambient/drone']) }),
    Object.freeze({ group: 'Acoustic/composed', styles: Object.freeze(['Jazz', 'Blues', 'Country/Americana', 'Folk/acoustic', 'Gospel', 'Classical/chamber', 'Orchestral/cinematic', 'Experimental/noise']) }),
    Object.freeze({ group: 'Regional/rhythmic', styles: Object.freeze(['Reggae/dub', 'Dancehall', 'Salsa/son', 'Bossa/samba', 'Reggaeton', 'Afrobeat/African pop', 'South Asian pop', 'Middle Eastern pop']) })
  ]),
  endpoint: 'complete editable composition saved and recoverable, ready for audio',
  modelPolicy: 'GPT-6 Luna Max only for plan/composition generation and independent model review; human artistic approval is recorded separately.',
  reviewPolicy: 'Every case requires plan review before composition generation. Independent composition review evaluates the case criteria. Engineering qualification is not human artistic approval.',
  counts: Object.freeze({ namedStyles: 32, casesPerNamedStyle: 2, namedStyleCases: 64, hybrids: 8, stressCases: 8, totalCases: 80 }),
  namedStyles: Object.freeze(styles),
  hybrids: Object.freeze(hybridCases.map((spec, index) => makeEdgeCase(spec, index))),
  stressCases: Object.freeze(stressCases.map((spec, index) => makeStressCase(spec, index))),
  cases: Object.freeze(cases)
});

export default catalog;

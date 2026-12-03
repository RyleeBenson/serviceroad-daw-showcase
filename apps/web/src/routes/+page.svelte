<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { dev } from '$app/environment';
  import SongWorkspace from '$lib/workspace/SongWorkspace.svelte';
  import SongLibrary from '$lib/workspace/SongLibrary.svelte';
  import BrowserArchive from '$lib/parity/BrowserArchive.svelte';
  import GlobalPlayer from '$lib/parity/GlobalPlayer.svelte';
  import CreatePanel from '$lib/create/CreatePanel.svelte';
  import { readNavigationState, writeNavigationState } from '$lib/workspace/navigation-state';
  import type { ControlSong, ControlTake } from '$lib/control-api';
  import type { PlayerTrack } from '$lib/parity/types';
  type View = 'song' | 'create' | 'score' | 'library' | 'archive';
  let view: View = 'song';
  let mode: 'simple' | 'advanced' = 'simple';
  let ready = false;
  let songToOpen: string | null = null;
  let currentSong: ControlSong | null = null;
  let workspace: SongWorkspace;
  let takes: ControlTake[] = [];
  let track: PlayerTrack | null = null;
  let playRequest = 0, playbackError = '';
  function show(next: View) { view = next; }
  function openSong(song: ControlSong) { if (!workspace?.openSavedSong(song.id)) return; currentSong = null; songToOpen = song.id; view = 'song'; }
  function openSongId(id: string) { if (!workspace?.openSavedSong(id)) return; currentSong = null; songToOpen = id; view = 'song'; }
  function opened(song: ControlSong) { currentSong = song; songToOpen = song.id; writeNavigationState({ lastSongId: song.id }); }
  function stale(id: string) { if (songToOpen === id) { songToOpen = null; currentSong = null; writeNavigationState({ lastSongId: null }); } }
  function playerItem(take: ControlTake): PlayerTrack { const path = take.audio.contentUrl; return { id: `durable:${take.id}`, title: take.name, url: path.startsWith('/control/') ? path : `/control${path.startsWith('/') ? '' : '/'}${path}` }; }
  function play(take: ControlTake) { if (!takes.some(item => item.id === take.id)) takes = [...takes, take]; track = playerItem(take); playbackError = ''; playRequest++; }
  function select(id: string) { const take = takes.find(item => `durable:${item.id}` === id); if (take) { track = playerItem(take); playbackError = ''; } }
  function newSong() { if (workspace?.beginNewSong()) { currentSong = null; songToOpen = null; view = 'create'; } }
  onMount(() => { songToOpen = readNavigationState().lastSongId; ready = true; });
  onDestroy(() => { if (typeof document !== 'undefined') document.documentElement.style.removeProperty('--service-road-player-height'); });
  $: activeDurableTakeId = track?.id.startsWith('durable:') ? track.id.slice(8) : null;
  $: queue = takes.map(playerItem);
</script>
<svelte:head><title>Service Road Music Workstation</title></svelte:head>
<div class="workstation-shell">
  <aside class="workstation-rail"><b class="brand">SERVICE ROAD</b><nav aria-label="Primary navigation">
    <button class:active={view === 'song'} onclick={() => show('song')}>Continue working</button>
    <button class:active={view === 'create'} onclick={() => show('create')}>Create</button>
    <button class:active={view === 'score'} onclick={() => show('score')}>Score</button>
    <button class:active={view === 'library'} onclick={() => show('library')}>Library</button>
    <details><summary>More tools</summary><button class:active={view === 'archive'} onclick={() => show('archive')}>Browser archive</button><a href="#/durable">Historical recordings & recovery</a>{#if dev}<a href="#/development">Development renderer tools</a>{/if}</details>
  </nav><p>One saved Song, from idea to recording</p></aside>
  <main class="workstation-main">
    <header class="workstation-heading"><div><h1>{view === 'song' ? 'Song Workspace' : view === 'archive' ? 'Browser archive' : view[0].toUpperCase() + view.slice(1)}</h1>{#if currentSong}<p>Selected Song: {currentSong.name}</p>{/if}</div><button onclick={newSong} disabled={!ready}>New Song</button></header>
    {#if view === 'create'}<CreatePanel onPlay={play} onOpenSong={openSongId}/>{/if}
    {#if view === 'score'}<section class="score-lens" aria-label="Song score"><p>Edit the selected Song’s canonical composition below. ABC, MIDI, score, and tab files are reviewed references. A renderer ABC projection is not a lossless score editor.</p>{#if !currentSong}<p>Open a saved Song from Library, or start one with Create.</p>{/if}</section>{/if}
    <!-- One mounted canonical workspace owns editors, selected Song, and Commit recovery. -->
    <div class:workspace-hidden={view === 'library' || view === 'archive' || view === 'create'}>
      {#if ready}<SongWorkspace bind:this={workspace} humanWorkspace={true} {songToOpen} creationMode={mode} scoreFocused={view === 'score'} onSongCleared={() => { currentSong = null; songToOpen = null; }} onSongOpened={opened} onStaleSongReference={stale} onPlay={() => {}} onPlayDurable={play} onTakesLoaded={items => takes = items} {activeDurableTakeId} {playbackError}/>{:else}<p role="status">Restoring your Song context…</p>{/if}
    </div>
    {#if view === 'library'}<SongLibrary onOpen={openSong} onPlay={play}/>{:else if view === 'archive'}<BrowserArchive {currentSong} onOpenSong={openSong}/>{/if}
  </main>
</div>
<GlobalPlayer {track} {queue} {playRequest} onselect={select} onAssetError={item => playbackError = `Saved audio unavailable: ${item.title}`} onHeightChange={height => document.documentElement.style.setProperty('--service-road-player-height', `${height}px`)}/>
<style>
  :global(*){box-sizing:border-box} :global(body){margin:0} .workstation-shell{min-height:100vh}.workstation-rail{position:fixed;inset:0 auto 0 0;width:230px;padding:28px 18px;border-right:1px solid var(--line);background:var(--panel);display:flex;flex-direction:column;z-index:4}.brand{letter-spacing:.15em;font-size:13px}.workstation-rail nav{display:grid;gap:8px;height:auto;margin:30px 0 0;align-content:start}.workstation-rail nav button{display:block;text-align:left;width:100%;border-radius:10px}.workstation-rail nav .active{background:var(--active-bg);border-color:var(--active-border)}.workstation-rail details{padding:8px;border:1px solid var(--line);border-radius:10px}.workstation-rail summary{cursor:pointer;margin-bottom:8px}.workstation-rail a{display:block;color:var(--cyan);margin:12px 4px;font-size:13px}.workstation-rail p{font-size:12px;color:var(--muted);margin-top:auto}.workstation-main{margin-left:230px;padding:28px 24px calc(var(--service-road-player-height,72px) + 24px);max-width:1600px}.workstation-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:18px}.workstation-heading h1{margin:0;font-size:30px}.workstation-heading p{margin:4px 0;color:var(--muted)}.score-lens{border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:16px}.score-lens p{color:var(--muted);margin-bottom:0}.workspace-hidden{display:none}
  @media(max-width:800px){.workstation-rail{position:static;width:100%;padding:16px}.workstation-rail nav{display:flex;flex-wrap:wrap;margin:14px 0 0}.workstation-rail nav button{width:auto}.workstation-rail p{display:none}.workstation-main{margin-left:0;padding:20px 12px calc(var(--service-road-player-height,72px) + 24px)}.workstation-heading h1{font-size:25px}}
</style>

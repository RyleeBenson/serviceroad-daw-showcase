<script lang="ts">
  import { onMount } from 'svelte';
  import { listAllSongs, listProjects, listTakes } from '$lib/control-api';
  import type { ControlSong, ControlProject, ControlTake } from '$lib/control-api';
  export let onOpen: (song: ControlSong) => void;
  export let onPlay: (take: ControlTake) => void;
  let songs: ControlSong[] = [], projects: ControlProject[] = [], takes: ControlTake[] = [];
  let selected: ControlSong | null = null;
  let loading = false, takesLoading = false, error = '', search = '';
  let request = 0;
  async function refresh() {
    loading = true; error = '';
    try { const [songList, projectList] = await Promise.all([listAllSongs(), listProjects()]); songs = songList.songs; projects = projectList.projects; }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { loading = false; }
  }
  async function select(song: ControlSong) {
    const sequence = ++request;
    selected = song; takes = []; takesLoading = true; error = '';
    try { const result = await listTakes(song.id); if (sequence === request) takes = result.takes; }
    catch (cause) { if (sequence === request) error = cause instanceof Error ? cause.message : String(cause); }
    finally { if (sequence === request) takesLoading = false; }
  }
  onMount(() => { void refresh(); return () => { request++; }; });
</script>
<section aria-label="Durable Song Library">
  <header><div><h2>Your saved Songs</h2><p>Projects, Plans, and recordings are read from the control API. Browser recordings are kept in the separate archive.</p></div><button onclick={() => void refresh()} disabled={loading}>Refresh Songs</button></header>
  <label>Search Songs<input bind:value={search} /></label>
  {#if loading}<p role="status">Reading saved Songs…</p>{/if}
  {#if error}<p role="alert">Saved Library could not be read: {error}. Browser-local content has not been substituted.</p>{/if}
  <div class="songs">{#each songs.filter(song => `${song.name} ${projects.find(project => project.id === song.projectId)?.name ?? ''}`.toLowerCase().includes(search.toLowerCase())) as song (song.id)}<article><h3>{song.name}</h3><small>{projects.find(project => project.id === song.projectId)?.name ?? 'Project'} · {song.id}</small><div><button onclick={() => onOpen(song)}>Open Song</button><button onclick={() => void select(song)}>Show recordings</button></div></article>{/each}</div>
  {#if !loading && !error && !songs.length}<p>No saved Songs yet. Use Create to start a Song.</p>{/if}
  {#if selected}<h3>Recordings for {selected.name}</h3>{#if takesLoading}<p role="status">Reading recordings…</p>{:else}{#each takes as take (take.id)}<article><b>{take.name}</b><p>{take.commit ? `Commit ${take.commit.id}` : 'Historical / raw recording · no Commit lineage claimed'}</p><button onclick={() => onPlay(take)}>Play recording</button><button onclick={() => onOpen(selected!)}>Open owning Song</button></article>{:else}<p>No saved recordings for this Song.</p>{/each}{/if}{/if}
</section>
<style>section{display:grid;gap:16px}header{display:flex;justify-content:space-between;gap:20px;align-items:start}h2,h3{margin:0 0 8px}p,small{color:var(--muted,#aaa)}.songs{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}article{border:1px solid var(--line,#444);border-radius:12px;padding:16px;overflow-wrap:anywhere}article div{display:flex;gap:8px;margin-top:12px}button,input{font:inherit;padding:10px;border:1px solid var(--line,#444);border-radius:8px;color:inherit;background:var(--control-bg,#222)}label{display:grid;gap:6px}button{cursor:pointer}button:disabled{opacity:.5}</style>

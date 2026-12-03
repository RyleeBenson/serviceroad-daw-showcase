<script lang="ts">
  import { dev } from '$app/environment';
  import { onMount } from 'svelte';
  let workbench: typeof import('../DevelopmentWorkbench.svelte').default | null = null;
  onMount(async () => { if (dev) workbench = (await import('../DevelopmentWorkbench.svelte')).default; });
</script>
<svelte:head><title>Service Road development tools</title></svelte:head>
{#if dev}
  <p>Development-only renderer and fixture tools. Their browser-local results are not canonical Song commits. <a href="#/">Return to Song workspace</a></p>
  {#if workbench}<svelte:component this={workbench}/>{:else}<p>Loading development tools…</p>{/if}
{:else}
  <main><h1>Development tools are unavailable in this build</h1><p>Your saved Songs and browser archive remain available.</p><a href="#/">Return to Song workspace</a></main>
{/if}

<script lang="ts">
  export let label = 'Support details';
</script>

<details class="support-details">
  <summary>{label}</summary>
  <div class="support-content"><slot /></div>
</details>

<style>
  .support-details { border-top: 1px solid var(--line, #363641); padding-top: 8px; font-size: 12px; color: var(--text-subtle, #b8bbc5); overflow-wrap: anywhere; }
  summary { cursor: pointer; width: fit-content; padding: 6px 0; }
  summary:focus-visible { outline: 2px solid var(--cyan, #82ddd5); outline-offset: 3px; }
  .support-content { display: grid; gap: 8px; padding-top: 8px; }
</style>

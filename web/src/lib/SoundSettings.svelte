<script lang="ts">
  import { t, type Key } from "./i18n.svelte";
  import { sound, SOUNDS } from "./sound.svelte";
</script>

<h3>{t("sounds")}</h3>
{#each SOUNDS as s}
  <div class="sound">
    <label class="check"><input type="checkbox" bind:checked={sound.settings[s].on} onchange={() => sound.save()} />{t(`snd_${s}` as Key)}</label>
    <input type="range" min="0" max="200" step="10" aria-label="{t('volume')}: {t(`snd_${s}` as Key)}" bind:value={sound.settings[s].volume} onchange={() => sound.save()} />
    <button type="button" aria-label="{t('listen')}: {t(`snd_${s}` as Key)}" onclick={() => sound.test(s)}>♪</button>
  </div>
{/each}

<style>
  h3 { margin: 1.25rem 0 0.5rem; font-size: 1rem; }
  .sound { display: grid; grid-template-columns: 1fr minmax(5rem, 9rem) auto; gap: 0.75rem; align-items: center; margin: 0.4rem 0; }
  .check { display: flex; align-items: center; gap: 0.6rem; margin: 0; min-height: 2.75rem; }
  .check input { flex: none; width: 1.25rem; min-height: 1.25rem; margin: 0; accent-color: var(--accent); }
  input[type="range"] { padding: 0; margin: 0; border: 0; background: none; accent-color: var(--accent); }
</style>

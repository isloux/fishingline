<script lang="ts">
  import { DEFAULT_LEVELS, MAX_LEVELS, newClock, validLevels, type Level } from "./clock";
  import { t, type Key } from "./i18n.svelte";
  import type { Room } from "./room.svelte";
  import { MAX_SIZE, tablesFor } from "./seating";
  let { room, players = 0 }: { room: Room; players?: number } = $props();

  const copy = (levels: Level[]) => levels.map((l) => ({ ...l }));
  // A draft: opened once, then edited here until saved.
  // svelte-ignore state_referenced_locally
  let levels = $state(copy(room.clock.levels));
  // svelte-ignore state_referenced_locally
  let stack = $state(room.stack);
  // svelte-ignore state_referenced_locally
  let perTable = $state(room.perTable);
  // svelte-ignore state_referenced_locally
  let final = $state(room.final);
  let saved = $state(false);
  const valid = $derived(validLevels(levels) && Number.isInteger(stack) && stack > 0);
  const fields = [["small", 0], ["big", 1], ["ante", 0], ["minutes", 1], ["rest", 0]] as const;

  function save(e: SubmitEvent) {
    e.preventDefault();
    const plain = $state.snapshot(levels);
    room.save({ clock: newClock(plain), stack, perTable, final });
    room.remember(plain);
    saved = true;
  }
  const add = () => levels.push({ ...levels[levels.length - 1], rest: 0 });
</script>

<form onsubmit={save} oninput={() => (saved = false)}>
  <h3>{t("levels")}</h3>
  <div class="scroll">
    <table>
      <thead><tr><th>#</th>{#each fields as [f]}<th>{t(`lv_${f}` as Key)}</th>{/each}<th></th></tr></thead>
      <tbody>
        {#each levels as l, i}
          <tr>
            <td>{i + 1}</td>
            {#each fields as [f, min]}
              <td><input type="number" inputmode="numeric" {min} step="1" required aria-label="{t(`lv_${f}` as Key)} {i + 1}" bind:value={l[f]} /></td>
            {/each}
            <td><button type="button" class="link" disabled={levels.length === 1} aria-label={t("removeLevel", { n: i + 1 })} onclick={() => { levels.splice(i, 1); saved = false; }}>✕</button></td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <div class="row">
    <button type="button" disabled={levels.length >= MAX_LEVELS} onclick={() => { add(); saved = false; }}>{t("addLevel")}</button>
    <button type="button" onclick={() => { levels = copy(DEFAULT_LEVELS); saved = false; }}>{t("defaultLevels")}</button>
  </div>
  <h3>{t("tables")}</h3>
  <div class="pair">
    <label>{t("perTable")}
      <select bind:value={perTable}>
        {#each { length: MAX_SIZE - 1 }, i}<option value={i + 2}>{i + 2}</option>{/each}
      </select>
    </label>
    <label>{t("finalSize")}
      <select bind:value={final}>
        {#each { length: MAX_SIZE - 1 }, i}<option value={i + 2}>{i + 2}</option>{/each}
      </select>
    </label>
    <label>{t("stack")}<input type="number" inputmode="numeric" min="1" step="1" required bind:value={stack} /></label>
  </div>
  {#if players > 1}<p class="soft small">{t("tablesFor", { n: players, tables: tablesFor(players, { perTable, final }) })}</p>{/if}
  <button class="main" disabled={!valid}>{t("save")}</button>
  {#if saved}<span role="status">✓ {t("savedHere")}</span>{/if}
</form>

<style>
  h3 { margin: 1.25rem 0 0.5rem; font-size: 1rem; }
  td, th { padding: 0.25rem; }
  td input { min-width: 3.6rem; margin: 0; padding: 0.25rem; text-align: center; appearance: textfield; }
  td input::-webkit-inner-spin-button { display: none; }
  form .row { margin: 0.75rem 0; }
  .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); gap: 1rem; align-items: end; }
</style>

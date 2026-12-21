<script lang="ts">
  import { t } from "./i18n.svelte";
  import type { Seat } from "./seating";
  let { seats, name }: { seats: Seat[]; name: (entryIdx: number) => string } = $props();
  const tables = $derived([...Map.groupBy(seats, (s) => s.table)]);
  const final = $derived(tables.length === 1);
  const around = (i: number, n: number) => {
    const a = Math.PI / 2 + (i * 2 * Math.PI) / n;
    return `left: ${50 + 43 * Math.cos(a)}%; top: ${50 + 38 * Math.sin(a)}%`;
  };
</script>

<div class="tables">
  {#each tables as [number, list] (number)}
    <section aria-label={t("table", { n: number })}>
      <div class="oval" aria-hidden="true">
        <div class={["felt", { final }]}>
          {#if final}<span class="badge">{t("finalTable")}</span>{/if}
          <strong>{t("table", { n: number })}</strong>
          <span>{list.length === 1 ? t("player1") : t("players", { n: list.length })}</span>
        </div>
        {#each list as s, i (s.entryIdx)}
          <span class="seat" style={around(i, list.length)}><b>{s.seat}</b><span class="who">{name(s.entryIdx)}</span></span>
        {/each}
      </div>
      <ol>{#each list as s (s.entryIdx)}<li value={s.seat}><b>{s.seat}</b> {name(s.entryIdx)}</li>{/each}</ol>
    </section>
  {/each}
</div>

<style>
  .tables { display: grid; gap: 1.5rem; }
  .oval { position: relative; aspect-ratio: 16 / 10; max-width: 40rem; margin: 0 auto; }
  .felt {
    position: absolute; inset: 11%; display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: 50%;
    border: 0.375rem solid #451a03; color: #fff; background: radial-gradient(ellipse at 50% 42%, #1d6b45, #14522f 55%, #0e3d23); box-shadow: inset 0 0 2.5rem rgba(0, 0, 0, 0.55);
  }
  .felt.final { border-color: #d08a16; box-shadow: inset 0 0 2.5rem rgba(0, 0, 0, 0.55), 0 0 1.75rem rgba(245, 166, 35, 0.35); }
  .felt strong { font-size: 1.2rem; }
  .felt span { font-size: 0.8rem; }
  .felt .badge { padding: 0.1rem 0.6rem; border-radius: 99rem; background: #f2c94c; color: #2a1f00; font-weight: 700; }
  .seat {
    position: absolute; transform: translate(-50%, -50%); display: flex; gap: 0.5rem; max-width: 9.5rem; padding: 0.4rem 0.65rem; border-radius: 0.5rem;
    border: 1px solid rgba(252, 211, 77, 0.7); background: linear-gradient(#3f3f46, #18181b); color: #fff; font-size: 0.9rem; box-shadow: 0 4px 10px rgba(0, 0, 0, 0.35);
  }
  .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #fef3c7; font-weight: 600; }
  ol { display: none; list-style: none; margin: 0.5rem 0 0; padding: 0; grid-template-columns: 1fr 1fr; gap: 0.25rem 1rem; }
  li { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  li b { display: inline-block; min-width: 1.25rem; color: var(--accent-text); }
  /* Names do not fit around the oval on a phone, so they go below it. */
  @media (max-width: 39.99rem) { .who { display: none; } ol { display: grid; } }
  /* For screen readers, the list is there on wide screens too. */
  @media (min-width: 40rem) { ol { display: block; position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } section { position: relative; } }
</style>

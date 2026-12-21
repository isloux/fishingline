<script lang="ts">
  import { app } from "./app.svelte";
  import type { Ranked } from "./club";
  import { t } from "./i18n.svelte";
  let { rows, seasonId }: { rows: Ranked[]; seasonId: number } = $props();
  const top = $derived(rows.slice(0, 3));
  const rest = $derived(rows.slice(3, 10));
</script>

<section class="card">
  <div class="row spread">
    <h2 class="eyebrow">{t("ranking")}</h2>
    <a class="small" href="/seasons/{seasonId}">{t("seeAll")}</a>
  </div>
  {#if rows.length}
    <ol class="podium">
      {#each top as r, i (r.player)}
        <li class="slot{i + 1}">
          <span class="medal">{r.rank}</span>
          <a href="/players/{r.player}">{app.player(r.player)}</a>
          <span><b>{r.points}</b> <span class="soft small">pts</span></span>
        </li>
      {/each}
    </ol>
    {#if rest.length}
      <ol class="rest">
        {#each rest as r (r.player)}
          <li>
            <span class="soft">{r.rank}</span><a href="/players/{r.player}">{app.player(r.player)}</a>
            <span class="soft small">{r.played} T</span><b>{r.points}</b>
          </li>
        {/each}
      </ol>
    {/if}
  {:else}<p class="empty">{t("none")}</p>{/if}
</section>

<style>
  .eyebrow { margin: 0; }
  ol { list-style: none; margin: 0; padding: 0; }
  a { text-decoration: none; }
  .podium { display: grid; grid-template-columns: 1fr 1.15fr 1fr; align-items: end; gap: 0.5rem; padding: 1.25rem 0 0.5rem; }
  .podium li { display: grid; justify-items: center; gap: 0.25rem; text-align: center; min-width: 0; }
  .podium a { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .slot1 { grid-area: 1 / 2; font-size: 1.15rem; }
  .slot2 { grid-area: 1 / 1; }
  .slot3 { grid-area: 1 / 3; }
  b { font: 600 1.2rem var(--display); color: var(--accent-text); }
  .slot1 b { font-size: 1.5rem; }
  .medal {
    display: grid; place-items: center; width: 2.75rem; height: 2.75rem; margin-bottom: 0.25rem; border-radius: 50%;
    font: 600 1.25rem var(--display); color: #1f242b; background: linear-gradient(140deg, #e8eaed, #bcc3cb 40%, #7d8793);
    box-shadow: 0 1px 0 rgba(255, 255, 255, 0.5) inset, 0 0 0 2px rgba(188, 195, 203, 0.25), 0 8px 16px -6px rgba(188, 195, 203, 0.3);
  }
  .slot1 .medal {
    width: 3.5rem; height: 3.5rem; font-size: 1.6rem; color: #2a1f00; background: linear-gradient(140deg, #f5d98a, #f2c94c 40%, #c99717);
    box-shadow: 0 1px 0 rgba(255, 255, 255, 0.5) inset, 0 0 0 2px rgba(242, 201, 76, 0.25), 0 12px 24px -6px rgba(242, 201, 76, 0.4);
  }
  .slot3 .medal {
    color: #2a1409; background: linear-gradient(140deg, #d89b77, #c67a4a 40%, #7e4a27);
    box-shadow: 0 1px 0 rgba(255, 255, 255, 0.4) inset, 0 0 0 2px rgba(198, 122, 74, 0.25), 0 8px 16px -6px rgba(198, 122, 74, 0.3);
  }
  .rest { border-top: 1px solid var(--line); margin-top: 0.75rem; padding-top: 0.5rem; }
  .rest li { display: grid; grid-template-columns: 1.75rem 1fr auto auto; align-items: center; gap: 0.75rem; padding: 0.45rem 0.25rem; }
  .rest a { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>

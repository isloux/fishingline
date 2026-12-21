<script lang="ts">
  import { TournamentStatus } from "$ledger/types";
  import Actions from "$lib/Actions.svelte";
  import { app } from "$lib/app.svelte";
  import { isDecided, ranking } from "$lib/club";
  import { t } from "$lib/i18n.svelte";
  import Landing from "$lib/Landing.svelte";
  import Podium from "$lib/Podium.svelte";
  import Poster from "$lib/Poster.svelte";
  import TournamentList from "$lib/TournamentList.svelte";

  const all = $derived(app.club.tournaments);
  // The one being played, or else the one to register for.
  const next = $derived(
    all.findLast((x) => x.status === TournamentStatus.Running) ?? all.find((x) => x.status === TournamentStatus.Registering)
  );
  const decided = $derived(all.filter(isDecided).sort((a, b) => b.startedAt! - a.startedAt!).slice(0, 4));
  const season = $derived(app.club.seasons.at(-1));
  const others = $derived(all.filter((x) => x.id !== next?.id && !decided.includes(x)));
</script>

{#if !app.me}<Landing />{/if}
<div class="grid">
  {#if next}
    <Poster x={next} level={2} eyebrow={next.status === TournamentStatus.Running ? t("current") : t("next")}><Actions x={next} /></Poster>
  {:else}
    <section class="none"><span aria-hidden="true">♠</span><h2 class="eyebrow">{t("next")}</h2><p>{t("noNext")}</p></section>
  {/if}
  <section class="card latest"><h2 class="eyebrow">{t("latest")}</h2><TournamentList tournaments={decided} /></section>
</div>
{#if season}<Podium rows={ranking(all.filter((x) => x.seasonId === season.id))} seasonId={season.id} />{/if}
{#if others.length}
  <section class="card"><h2 class="eyebrow">{t("tournaments")}</h2><TournamentList tournaments={others} /></section>
{/if}

<style>
  .grid { display: grid; gap: 1rem; }
  .latest { margin: 0; }
  @media (min-width: 64rem) { .grid { grid-template-columns: 1fr 1fr; gap: 2rem; } }
  .none { display: grid; place-content: center; justify-items: center; min-height: 12.5rem; padding: 2rem; border: 1px solid var(--line); border-radius: 1.5rem; background: var(--poster); text-align: center; }
  .none span { font-size: 3rem; line-height: 1; color: rgba(245, 166, 35, 0.35); }
  .none p { font: italic 500 1.35rem var(--display); color: var(--soft); }
</style>

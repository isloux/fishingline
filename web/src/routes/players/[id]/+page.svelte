<script lang="ts">
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { ranking, results } from "$lib/club";
  import { t } from "$lib/i18n.svelte";

  const person = $derived(app.club.players.get(page.params.id ?? ""));
  const seasons = $derived(
    app.club.seasons.flatMap((s) => {
      const row = ranking(app.club.tournaments.filter((x) => x.seasonId === s.id)).find((r) => r.player === person?.id);
      return row ? [{ s, row }] : [];
    })
  );
  const played = $derived(
    app.club.tournaments
      .filter((x) => x.startedAt !== null)
      .flatMap((x) => results(x).filter((r) => r.entry.player === person?.id && r.place).map((r) => ({ x, r })))
      .sort((a, b) => b.x.startedAt! - a.x.startedAt!)
  );
</script>

{#if !person}
  <p>{t("notFound")}</p>
{:else}
  <h1>{person.name}</h1>
  {#if !person.active}<p class="soft">{t("inactive")}</p>{/if}
  {#each seasons as { s, row } (s.id)}
    <a class="card stats" href="/seasons/{s.id}">
      <span class="eyebrow">{t("season", { n: s.id + 1 })}</span>
      <span><b class="gold">{row.rank}</b>{t("rank")}</span><span><b>{row.points}</b>{t("points")}</span>
      <span><b>{row.wins}</b>{t("wins")}</span><span><b>{row.knockouts}</b>{t("knockouts")}</span>
    </a>
  {/each}
  <h2>{t("playerResults")}</h2>
  <div class="card flush scroll">
    {#if played.length}
      <table>
        <thead><tr><th>{t("tournaments")}</th><th class="num">{t("place")}</th><th class="num">{t("knockouts")}</th><th class="num">{t("points")}</th></tr></thead>
        <tbody>
          {#each played as { x, r } (x.id)}
            <tr>
              <td><a href="/t/{x.id}">{app.title(x)}</a><div class="soft small">{app.when(x)}</div></td>
              <td class="num">{r.place}</td><td class="num">{r.knockouts}</td><td class="num total">{r.points?.total ?? ""}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}<p class="empty">{t("none")}</p>{/if}
  </div>
{/if}

<style>
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; text-decoration: none; }
  .stats:hover { color: inherit; border-color: rgba(245, 166, 35, 0.4); }
  .stats .eyebrow { grid-column: 1 / -1; margin: 0; }
  .stats span:not(.eyebrow) { display: grid; font-size: 0.72rem; color: var(--soft); overflow-wrap: anywhere; }
  b { font: 500 clamp(1.4rem, 5vw, 1.9rem) / 1.2 var(--display); color: var(--text); }
</style>

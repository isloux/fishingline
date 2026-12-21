<script lang="ts">
  import { TournamentStatus } from "$ledger/types";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { ranking } from "$lib/club";
  import { date, t } from "$lib/i18n.svelte";
  import TournamentList from "$lib/TournamentList.svelte";

  const season = $derived(app.club.seasons[Number(page.params.id)]);
  const mine = $derived(app.club.tournaments.filter((x) => x.seasonId === season?.id));
  const rows = $derived(ranking(mine));
  const awaiting = $derived(mine.filter((x) => x.status === TournamentStatus.Finished).length);
</script>

{#if !season}
  <p>{t("notFound")}</p>
{:else}
  <nav class="row small">
    {#each app.club.seasons as s (s.id)}
      <a href="/seasons/{s.id}" aria-current={s.id === season.id ? "page" : undefined}>{t("season", { n: s.id + 1 })}</a>
    {/each}
  </nav>
  <h1>{t("ranking")}, {t("season", { n: season.id + 1 }).toLowerCase()}</h1>
  <p class="soft">{t("seasonDates", { from: date(season.startsAt), to: date(season.endsAt) })}</p>
  <div class="card scroll">
    {#if rows.length}
      <table>
        <thead>
          <tr>
            <th class="num">{t("rank")}</th><th>{t("player")}</th><th class="num">{t("points")}</th>
            <th class="num">{t("played")}</th><th class="num">{t("wins")}</th>
            <th class="num wide">{t("knockouts")}</th><th class="num wide">{t("best")}</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.player)}
            <tr>
              <td class="num">{r.rank}</td><td><a href="/players/{r.player}">{app.player(r.player)}</a></td>
              <td class="num"><strong>{r.points}</strong></td><td class="num">{r.played}</td><td class="num">{r.wins}</td>
              <td class="num wide">{r.knockouts}</td><td class="num wide">{r.best}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}
      <p class="soft">{t("none")}</p>
    {/if}
  </div>
  <p class="soft small">{t("rankingNote")} {awaiting ? t("awaiting", { n: awaiting }) : ""}</p>
  <h2>{t("tournaments")}</h2>
  <div class="card"><TournamentList tournaments={mine} /></div>
{/if}

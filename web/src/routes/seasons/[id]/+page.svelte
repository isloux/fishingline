<script lang="ts">
  import { TournamentStatus } from "$ledger/types";
  import { goto } from "$app/navigation";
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
  <h1>{t("ranking")}, {t("season", { n: season.id + 1 }).toLowerCase()}</h1>
  <p class="soft">{t("seasonDates", { from: date(season.startsAt), to: date(season.endsAt) })}</p>
  {#if app.club.seasons.length > 1}
    <select aria-label={t("seasonTab")} value={season.id} onchange={(e) => goto(`/seasons/${e.currentTarget.value}`)}>
      {#each app.club.seasons as s (s.id)}<option value={s.id}>{t("season", { n: s.id + 1 })}</option>{/each}
    </select>
  {/if}
  <div class="card flush scroll">
    {#if rows.length}
      <table>
        <thead>
          <tr>
            <th class="num">{t("rank")}</th><th>{t("player")}</th><th class="num">{t("points")}</th>
            <th class="num">{t("played")}</th><th class="num">{t("wins")}</th>
            <th class="num wide">{t("knockouts")}</th><th class="num wide">{t("best")}</th><th class="num wide">{t("trend")}</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.player)}
            <tr class={{ me: r.player === app.me?.userId }}>
              <td class={["num", "rank", `r${r.rank}`]}>{r.rank}</td><td><a href="/players/{r.player}">{app.player(r.player)}</a></td>
              <td class="num total">{r.points}</td><td class="num">{r.played}</td><td class="num">{r.wins}</td>
              <td class="num wide">{r.knockouts}</td><td class="num wide">{r.best}</td>
              <td class={["num", "wide", { up: r.trend > 0, bad: r.trend < 0 }]}>{r.trend > 0 ? `+${r.trend}` : r.trend || "–"}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}
      <p class="empty">{t("none")}</p>
    {/if}
  </div>
  <p class="soft small">{t("rankingNote")} {awaiting ? t("awaiting", { n: awaiting }) : ""}</p>
  <h2>{t("tournaments")}</h2>
  <div class="card"><TournamentList tournaments={mine} /></div>
{/if}

<style>
  .rank { font-weight: 700; }
  .r1 { color: #facc15; }
  .r2 { color: #cbd5e1; }
  .r3 { color: #e08a4c; }
  :global(.light) .r1 { color: #8a6100; }
  :global(.light) .r2 { color: #56616e; }
  :global(.light) .r3 { color: #96491a; }
  .up { color: var(--ok-text); font-weight: 600; }
  select { max-width: 14rem; }
</style>

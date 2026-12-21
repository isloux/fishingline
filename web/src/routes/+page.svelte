<script lang="ts">
  import { app } from "$lib/app.svelte";
  import { date, t } from "$lib/i18n.svelte";
  import TournamentList from "$lib/TournamentList.svelte";
</script>

<h1>{t("tournaments")}</h1>
{#each [...app.club.seasons].reverse() as s (s.id)}
  <section class="card">
    <div class="row spread">
      <h2 style="margin: 0"><a href="/seasons/{s.id}">{t("season", { n: s.id + 1 })}</a></h2>
      <span class="soft small">
        {t("seasonDates", { from: date(s.startsAt), to: date(s.endsAt) })}{s.open ? "" : ` · ${t("seasonClosed")}`}
      </span>
    </div>
    <TournamentList tournaments={app.club.tournaments.filter((x) => x.seasonId === s.id)} />
  </section>
{:else}
  <p class="soft">{t("none")}</p>
{/each}

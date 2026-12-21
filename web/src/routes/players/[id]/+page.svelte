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
    <p>
      <a href="/seasons/{s.id}">{t("season", { n: s.id + 1 })}</a>:
      {t("rank").toLowerCase()} {row.rank}, {row.points} {t("points").toLowerCase()}
    </p>
  {/each}
  <h2>{t("playerResults")}</h2>
  <div class="card scroll">
    {#if played.length}
      <table>
        <thead><tr><th>{t("tournaments")}</th><th class="num">{t("place")}</th><th class="num">{t("knockouts")}</th><th class="num">{t("points")}</th></tr></thead>
        <tbody>
          {#each played as { x, r } (x.id)}
            <tr>
              <td><a href="/t/{x.id}">{app.title(x)}</a><div class="soft small">{app.when(x)}</div></td>
              <td class="num">{r.place}</td><td class="num">{r.knockouts}</td><td class="num">{r.points?.total ?? ""}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}<p class="soft">{t("none")}</p>{/if}
  </div>
{/if}

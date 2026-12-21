<script lang="ts">
  import { NO_ELIMINATOR, TournamentStatus } from "$ledger/types";
  import { verifyTournament, type Verification } from "$ledger/verify";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import Actions from "$lib/Actions.svelte";
  import { isDecided, results } from "$lib/club";
  import { t } from "$lib/i18n.svelte";
  import { coefficient } from "$lib/points";
  import Poster from "$lib/Poster.svelte";

  const id = $derived(Number(page.params.id));
  const x = $derived(app.club.tournaments[id]);
  const rows = $derived(x ? results(x) : []);
  const name = (idx: number) => app.player(x.entries[idx].player);

  let checking = $state(false);
  let check = $state.raw<Verification | null>(null);
  async function verify() {
    checking = true;
    await app.act(async () => (check = await verifyTournament(app.ledger!, id)));
    checking = false;
  }
</script>

{#if !x}
  <p>{t("notFound")}</p>
{:else}
  <Poster {x} level={1}>
    <p class="soft small">
      <a href="/seasons/{x.seasonId}">{t("season", { n: x.seasonId + 1 })}</a> · {t("director")}: {app.account(x.director)}
    </p>
    {#if x.cancelReason}<p>{x.cancelReason}</p>{/if}
    <Actions {x} />
  </Poster>
  {#if isDecided(x) && rows.length}
    <section class="winner">
      <span aria-hidden="true">🏆</span>
      <h2>{t("won", { name: app.player(rows[0].entry.player) })}</h2>
    </section>
  {/if}

  <h2>{isDecided(x) ? t("finalRanking") : t("people")}</h2>
  <div class="card flush scroll">
    {#if rows.length}
      <table>
        <thead>
          <tr>
            <th class="num">{t("place")}</th><th>{t("player")}</th><th class="wide">{t("by")}</th>
            <th class="num">{t("knockouts")}</th>
            {#if isDecided(x)}
              <th class="num wide">{t("base")}</th><th class="num wide">{t("coef")}</th><th class="num wide">{t("ft")}</th>
              <th class="num wide">{t("itm")}</th><th class="num wide">{t("koPoints")}</th><th class="num">{t("points")}</th>
            {/if}
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.entry.idx)}
            <tr class={{ me: r.entry.player === app.me?.userId }}>
              <td class="num">{#if r.points && r.place <= 3}<span role="img" aria-label={String(r.place)}>{["🥇", "🥈", "🥉"][r.place - 1]}</span>{:else}{r.place || "–"}{/if}</td>
              <td><a href="/players/{r.entry.player}">{app.player(r.entry.player)}</a><span class="narrow soft small">{r.entry.by === NO_ELIMINATOR ? "" : t("confirmBy", { name: name(r.entry.by) })}</span></td>
              <td class="wide">{r.entry.by === NO_ELIMINATOR ? "" : name(r.entry.by)}</td>
              <td class="num">{r.knockouts}</td>
              {#if r.points}
                <td class="num wide soft">{rows.length - r.place + 1}</td><td class="num wide soft">{coefficient(r.place)}</td>
                <td class="num wide soft">{r.points.finalTable}</td><td class="num wide soft">{r.points.itm}</td>
                <td class="num wide soft">{r.points.knockouts}</td>
                <td class="num total">
                  <span class="wide">{r.points.total}</span>
                  <details class="narrow">
                    <summary>{r.points.total}</summary>
                    <span class="soft small">{t("detail", { place: r.points.place, itm: r.points.itm, ft: r.points.finalTable, ko: r.points.knockouts })}</span>
                  </details>
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}<p class="empty">{t("none")}</p>{/if}
  </div>
  {#if isDecided(x)}<p class="soft small wide">{t("legend")}</p>{/if}
  {#if x.status === TournamentStatus.Finished}<p class="soft small">{t("provisional")}</p>{/if}

  <button disabled={app.busy} onclick={verify}>{checking ? t("verifying") : t("verify")}</button>
  {#if check}
    <div role="status">
      {#if check.ok}<p>{t("verified")}</p>
      {:else}<p class="bad">{t("verifyFailed")}</p><ul>{#each check.problems as p}<li>{p}</li>{/each}</ul>{/if}
    </div>
  {/if}
{/if}

<style>
  .winner {
    display: flex; align-items: center; justify-content: center; gap: 0.75rem; margin: 1rem 0; padding: 1.25rem; text-align: center;
    border: 1px solid rgba(245, 166, 35, 0.3); border-radius: 1.25rem; font-size: 1.75rem;
    background: linear-gradient(180deg, rgba(245, 166, 35, 0.12), var(--card)); box-shadow: 0 0 40px -12px rgba(245, 166, 35, 0.25);
  }
  .winner h2 { margin: 0; font: 600 clamp(1.3rem, 4vw, 1.8rem) var(--display); }
</style>

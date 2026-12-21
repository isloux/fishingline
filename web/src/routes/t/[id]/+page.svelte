<script lang="ts">
  import { EntryStatus, NO_ELIMINATOR, TournamentStatus } from "$ledger/types";
  import { verifyTournament, type Verification } from "$ledger/verify";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { isDecided, results } from "$lib/club";
  import { t, type Key } from "$lib/i18n.svelte";

  const id = $derived(Number(page.params.id));
  const x = $derived(app.club.tournaments[id]);
  const rows = $derived(x ? results(x) : []);
  const playing = $derived(rows.filter((r) => !r.place).length);
  const mine = $derived(x?.entries.find((e) => e.player === app.me?.userId));
  const myPlace = $derived(rows.find((r) => r.entry === mine)?.place ?? 0);
  const isIn = $derived(mine?.status === EntryStatus.Registered);
  const canRegister = $derived(
    x && x.status <= TournamentStatus.Running && x.lateRegOpen &&
      (!mine || mine.status === EntryStatus.Withdrawn || mine.status === EntryStatus.NoShow)
  );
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
  <h1>{app.title(x)}</h1>
  <p class="soft">
    {app.when(x)} · <a href="/seasons/{x.seasonId}">{t("season", { n: x.seasonId + 1 })}</a> ·
    {t("director")}: {app.account(x.director)}
  </p>
  <p><strong>{t(`st${x.status}` as Key)}</strong>{x.cancelReason ? `: ${x.cancelReason}` : ""}
    {#if x.status === TournamentStatus.Running}· {t("left", { n: playing })}{/if}</p>

  <div class="row">
    {#if canRegister}
      {#if !app.me}<a class="button main" href="/account">{t("signInToRegister")}</a>
      {:else if !app.me.userId}<a class="button main" href="/account">{t("claimFirst")}</a>
      {:else}<button class="main" disabled={app.busy} onclick={() => app.act(() => app.ledger!.register(id))}>{t("register")}</button>{/if}
    {:else if isIn && x.status <= TournamentStatus.Running}
      <span>{t("youAreIn")}</span>
      {#if x.status === TournamentStatus.Registering}
        <button disabled={app.busy} onclick={() => app.act(() => app.ledger!.withdraw(id))}>{t("withdraw")}</button>
      {/if}
    {:else if myPlace}<span>{t("youAreOut", { n: myPlace })}</span>{/if}
    {#if app.me?.account === x.director && x.status <= TournamentStatus.Running}
      <a class="button" href="/t/{id}/run">{t("run")}</a>
    {/if}
  </div>

  <div class="card scroll">
    {#if rows.length}
      <table>
        <thead>
          <tr>
            <th class="num">{t("place")}</th><th>{t("player")}</th><th>{t("by")}</th>
            <th class="num">{t("knockouts")}</th>{#if isDecided(x)}<th class="num">{t("points")}</th>{/if}
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.entry.idx)}
            <tr>
              <td class="num">{r.place || "–"}</td>
              <td><a href="/players/{r.entry.player}">{app.player(r.entry.player)}</a></td>
              <td>{r.entry.by === NO_ELIMINATOR ? "" : name(r.entry.by)}</td>
              <td class="num">{r.knockouts}</td>
              {#if r.points}
                <td class="num">
                  <details>
                    <summary>{r.points.total}</summary>
                    <span class="soft small">{t("detail", { place: r.points.place, itm: r.points.itm, ft: r.points.finalTable, ko: r.points.knockouts })}</span>
                  </details>
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}<p class="soft">{t("none")}</p>{/if}
  </div>
  {#if x.status === TournamentStatus.Finished}<p class="soft small">{t("provisional")}</p>{/if}

  <button disabled={app.busy} onclick={verify}>{checking ? t("verifying") : t("verify")}</button>
  {#if check}
    <div role="status">
      {#if check.ok}<p>{t("verified")}</p>
      {:else}<p class="bad">{t("verifyFailed")}</p><ul>{#each check.problems as p}<li>{p}</li>{/each}</ul>{/if}
    </div>
  {/if}
{/if}

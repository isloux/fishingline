<script lang="ts">
  import { TournamentStatus } from "$ledger/types";
  import { app } from "$lib/app.svelte";
  import type { Person, Tournament } from "$lib/club";
  import Confirm from "$lib/Confirm.svelte";
  import { date, t, type Key } from "$lib/i18n.svelte";

  const day = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const seconds = (d: string, time: string) => Math.floor(new Date(`${d}T${time}`).getTime() / 1000);
  type Tab = "tournaments" | "seasonTab" | "people";
  const tabs: Tab[] = ["tournaments", "seasonTab", "people"];
  let tab = $state<Tab>("tournaments");
  let from = $state(day(new Date()));
  let to = $state(day(new Date(Date.now() + 180 * 86_400_000)));
  let season = $state<number | "">("");
  let director = $state("");
  let editing = $state<string | null>(null);
  let secret = $state("");
  let reason = $state("");
  let cancelReason = $state("");
  let newDirector = $state("");

  const now = Date.now() / 1000;
  const usable = $derived(app.club.seasons.filter((s) => s.open && s.endsAt > now));
  const chosen = $derived(season === "" ? usable.at(-1)?.id : season);
  const people = $derived([...app.club.players.values()].sort((a, b) => a.name.localeCompare(b.name)));
  const toLock = $derived(app.club.tournaments.filter((x) => x.status === TournamentStatus.Finished));
  const current = $derived(app.club.tournaments.filter((x) => x.status <= TournamentStatus.Running));

  async function recover(p: Person) {
    const ok = await app.act(() => app.ledger!.recoverAccount(p.id, secret.trim(), reason.trim()));
    if (ok) editing = null;
  }
  const open = (what: string) => {
    editing = editing === what ? null : what;
    secret = reason = cancelReason = newDirector = "";
  };
  const change = (x: Tournament) => app.act(() => app.ledger!.setDirector(x.id, newDirector));
</script>

{#snippet directors()}
  <option value="">{t("choose")}</option>
  {#each people.filter((p) => p.active) as p (p.id)}<option value={p.account}>{p.name}</option>{/each}
{/snippet}

<h1>{t("admin")}</h1>
{#if !app.me?.isSuperuser}
  <p>{t("onlySuperuser")}</p>
{:else}
  <div class="tabs" role="tablist">
    {#each tabs as k}
      <button role="tab" aria-selected={tab === k} onclick={() => { tab = k; editing = null; }}>{t(k)}</button>
    {/each}
  </div>

  {#if tab === "tournaments"}
  {#if toLock.length}
    <h2>{t("toValidate")}</h2>
    {#each toLock as x (x.id)}
      <div class="card">
        <p><a href="/t/{x.id}"><strong>{app.title(x)}</strong></a> <span class="soft">{app.when(x)}</span></p>
        <Confirm label={t("lock")} hint={t("lockHint")} onconfirm={() => app.act(() => app.ledger!.lockResults(x.id))} />
      </div>
    {/each}
  {/if}

  <h2>{t("newTournament")}</h2>
  <form class="card" onsubmit={(e) => { e.preventDefault(); void app.act(() => app.ledger!.createTournament(chosen!, director)); }}>
    <label>{t("season", { n: "" })}
      <select value={chosen} onchange={(e) => (season = Number(e.currentTarget.value))}>
        {#each usable as s (s.id)}<option value={s.id}>{t("season", { n: s.id + 1 })}</option>{/each}
      </select>
    </label>
    <label>{t("director")}<select bind:value={director} required>{@render directors()}</select></label>
    {#if app.ledger?.kind === "zksync"}<p class="soft small">{t("operatorNote")}</p>{/if}
    <button class="main" disabled={app.busy || chosen === undefined || !director}>{t("create")}</button>
  </form>

  {#each current as x (x.id)}
    <div class="card">
      <div class="row spread">
        <span><a href="/t/{x.id}"><strong>{app.title(x)}</strong></a> <span class="soft small">{t(`st${x.status}` as Key)} · {app.account(x.director)}</span></span>
        <button onclick={() => open(`t${x.id}`)} aria-expanded={editing === `t${x.id}`}>{t("manage")}</button>
      </div>
      {#if editing === `t${x.id}`}
        <label>{t("director")}<select bind:value={newDirector}>{@render directors()}</select></label>
        <button disabled={app.busy || !newDirector} onclick={() => change(x)}>{t("changeDirector")}</button>
        <label>{t("reason")}<input bind:value={cancelReason} maxlength="500" /></label>
        <Confirm label={t("cancelT")} danger disabled={!cancelReason.trim()} onconfirm={() => app.act(() => app.ledger!.cancelTournament(x.id, cancelReason.trim()))} />
      {/if}
    </div>
  {/each}

  {:else if tab === "seasonTab"}
  <h2>{t("newSeason")}</h2>
  <form class="card" onsubmit={(e) => { e.preventDefault(); void app.act(() => app.ledger!.createSeason(seconds(from, "00:00:00"), seconds(to, "23:59:59"))); }}>
    <label>{t("from")}<input type="date" bind:value={from} required /></label>
    <label>{t("to")}<input type="date" bind:value={to} required /></label>
    <button class="main" disabled={app.busy}>{t("create")}</button>
  </form>
  {#each app.club.seasons.filter((s) => s.open) as s (s.id)}
    <div class="card">
      <p><strong>{t("season", { n: s.id + 1 })}</strong> <span class="soft">{t("seasonDates", { from: date(s.startsAt), to: date(s.endsAt) })}</span></p>
      <Confirm label={t("closeSeason")} onconfirm={() => app.act(() => app.ledger!.closeSeason(s.id))} />
    </div>
  {/each}

  {:else}
  <ul class="card list">
    {#each people as p (p.id)}
      <li>
        <div class="row spread">
          <span><a href="/players/{p.id}">{p.name}</a>{#if !p.active} <span class="soft small">{t("inactive")}</span>{/if}</span>
          <button onclick={() => open(p.id)} aria-expanded={editing === p.id}>{t("manage")}</button>
        </div>
        {#if editing === p.id}
          <Confirm label={p.active ? t("deactivate") : t("reactivate")} danger={p.active} onconfirm={() => app.act(() => app.ledger!.setActive(p.id, !p.active))} />
          <label>{app.ledger?.kind === "sqlite" ? t("newPassword") : t("newAddress")}
            <input bind:value={secret} type={app.ledger?.kind === "sqlite" ? "password" : "text"} autocomplete="new-password" />
          </label>
          <label>{t("reason")}<input bind:value={reason} maxlength="500" /></label>
          <Confirm label={t("recover")} disabled={!secret || !reason.trim()} onconfirm={() => recover(p)} />
        {/if}
      </li>
    {/each}
  </ul>
  {/if}
{/if}

<style>
  .tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--line); margin-bottom: 1.25rem; }
  .tabs button { border: 0; border-bottom: 2px solid transparent; border-radius: 0.6rem 0.6rem 0 0; background: none; color: var(--soft); margin-bottom: -1px; }
  .tabs button[aria-selected="true"] { background: rgba(245, 166, 35, 0.1); border-bottom-color: var(--accent); color: var(--accent-text); }
</style>

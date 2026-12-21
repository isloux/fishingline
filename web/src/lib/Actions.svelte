<script lang="ts">
  // What the visitor can do about a tournament.
  import { EntryStatus, TournamentStatus } from "$ledger/types";
  import { app } from "./app.svelte";
  import { results, type Tournament } from "./club";
  import { t } from "./i18n.svelte";
  let { x }: { x: Tournament } = $props();

  const mine = $derived(x.entries.find((e) => e.player === app.me?.userId));
  const place = $derived(results(x).find((r) => r.entry === mine)?.place ?? 0);
  const canRegister = $derived(
    x.status <= TournamentStatus.Running && x.lateRegOpen &&
      (!mine || mine.status === EntryStatus.Withdrawn || mine.status === EntryStatus.NoShow)
  );
</script>

<div class="row">
  {#if canRegister}
    {#if !app.me}<a class="button main" href="/account">{t("signInToRegister")}</a>
    {:else if !app.me.userId}<a class="button main" href="/account">{t("claimFirst")}</a>
    {:else}<button class="main" disabled={app.busy} onclick={() => app.act(() => app.ledger!.register(x.id))}>{t("register")}</button>{/if}
  {:else if mine?.status === EntryStatus.Registered && x.status <= TournamentStatus.Running}
    <span class="chip">{t("youAreIn")}</span>
    {#if x.status === TournamentStatus.Registering}
      <button class="link" disabled={app.busy} onclick={() => app.act(() => app.ledger!.withdraw(x.id))}>{t("withdraw")}</button>
    {/if}
  {:else if place}<span>{t("youAreOut", { n: place })}</span>{/if}
  {#if app.me?.account === x.director && x.status <= TournamentStatus.Running}
    <a class="button" href="/t/{x.id}/run">{t("run")}</a>
  {/if}
</div>

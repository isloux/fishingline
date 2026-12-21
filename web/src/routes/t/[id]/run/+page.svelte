<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { LedgerError, NO_ELIMINATOR, TournamentStatus, ZERO_HASH } from "$ledger/types";
  import { submitOrder } from "$ledger/submit";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { inField } from "$lib/club";
  import ClockCard from "$lib/ClockCard.svelte";
  import Confirm from "$lib/Confirm.svelte";
  import { t, type Key } from "$lib/i18n.svelte";
  import { load, reconcile, save, type Pending } from "$lib/pending";
  import { Room } from "$lib/room.svelte";
  import RoomSounds from "$lib/RoomSounds.svelte";
  import { moved, type Seat } from "$lib/seating";
  import Tables from "$lib/Tables.svelte";

  const id = Number(page.params.id);
  const store = `pending:${app.id}:${id}`;
  const x = $derived(app.club.tournaments[id]);
  const name = (idx: number) => app.player(x.entries[idx].player);

  // Each bust is kept on this device until the record shows it.
  let kept = $state.raw<Pending>(load(store));
  const pending = $derived(x ? reconcile(x.order, kept) : { ...kept, conflict: false });
  $effect(() => {
    save(store, pending);
    // Forget a bust once it is recorded: if it is undone later, it must not look unsent.
    if (!pending.conflict && pending.busts.length < kept.busts.length) kept = pending;
  });
  const order = $derived(x ? [...x.order, ...(pending.conflict ? [] : pending.busts)] : []);
  const outIds = $derived(new Set(order.map((o) => o.entryIdx)));
  const field = $derived(x ? x.entries.filter(inField) : []);
  const playing = $derived(field.filter((e) => !outIds.has(e.idx)));
  const last = $derived(order.at(-1));
  const credited = $derived(new Set(order.map((o) => o.by)));

  const room = new Room(id);
  const directing = $derived(!!x && app.me?.account === x.director && x.status <= TournamentStatus.Running);
  $effect(() => {
    if (directing) untrack(() => room.save());
  });
  onMount(() => room.start());
  $effect(() => {
    const present = playing.map((e) => e.idx);
    if (directing && x.status === TournamentStatus.Running) untrack(() => room.seat(present));
  });
  const seats = $derived(room.seats);
  // Players sent to another table, until the director has told them.
  let toMove = $state.raw<Seat[]>([]);
  let before: Seat[] | null = null;
  $effect(() => {
    const now = seats;
    const was = before;
    before = now;
    if (!was) return;
    untrack(() => {
      const all = new Map([...toMove, ...moved(was, now)].map((m) => [m.entryIdx, m]));
      // Someone may have gone out, or been moved again, before the message was dismissed.
      toMove = now.filter((s) => all.has(s.entryIdx));
    });
  });

  let sending = $state(false);
  let out = $state<number | null>(null);
  let by = $state<number | null>(null);
  let absent = $state<number[]>([]);
  let reason = $state("");

  /** Safe to repeat: submitOrder skips what is already recorded. */
  async function send() {
    if (sending || app.busy || !pending.busts.length || pending.conflict) return;
    sending = true;
    try {
      // More may be entered while the first are being sent.
      for (let i = 0; i < 5 && pending.busts.length && !pending.conflict; i++) {
        const { base, busts } = pending;
        await submitOrder(app.ledger!, id, [...x.order.slice(0, base), ...busts]);
        if (!(await app.refreshAfter())) break;
      }
    } catch (e) {
      const code = e instanceof LedgerError ? e.code : "BackendError";
      // Unreachable: stay quiet and try again. Refused: say why.
      if (code !== "BackendError" && code !== "OrderMismatch") app.error = code;
      await app.refreshAfter();
    } finally {
      sending = false;
    }
  }
  onMount(() => {
    void send();
    const timer = setInterval(() => !app.error && void send(), 5000);
    const online = () => void send();
    window.addEventListener("online", online);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", online);
    };
  });

  function confirmOut() {
    kept = { base: pending.base, busts: [...pending.busts, { entryIdx: out!, by: by! }] };
    out = by = null;
    app.error = "";
    void send();
  }
  const undo = () =>
    app.act(async () => {
      // What is recorded decides whether there is anything to take back there.
      if (!(await app.refreshAfter())) throw new LedgerError("BackendError");
      if (pending.busts.length) kept = { base: pending.base, busts: pending.busts.slice(0, -1) };
      else await app.ledger!.undoElimination(id);
    });
  const toggle = (idx: number) => (absent = absent.includes(idx) ? absent.filter((i) => i !== idx) : [...absent, idx]);
</script>

{#if !x}
  <p>{t("notFound")}</p>
{:else}
  <p class="eyebrow"><a href="/t/{id}">{app.title(x)}</a></p>
  <h1>{t(`st${x.status}` as Key)}{x.status === TournamentStatus.Running ? ` · ${t("left", { n: playing.length })}` : ""}</h1>

  {#if app.me?.account !== x.director}
    <p>{t("notDirector")}</p>
  {:else if x.status === TournamentStatus.Registering}
    <p>{field.length === 1 ? t("player1") : t("players", { n: field.length })}: {field.map((e) => name(e.idx)).join(", ")}</p>
    {#if field.length < 2}<p class="soft">{t("needTwo")}</p>{/if}
    <section class="card">
      <h2>{t("setup")}</h2>
      <p>
        {t("setupLevels", { n: room.clock.levels.length, blinds: `${room.clock.levels[0].small} / ${room.clock.levels[0].big}`, breaks: room.clock.levels.filter((l) => l.rest).length })}<br />
        {t("setupTables", { n: room.perTable, final: room.final })}
      </p>
      <a class="button" href="/t/{id}/setup">{t("change")}</a>
    </section>
    <Confirm label={t("start")} hint={t("startHint")} disabled={field.length < 2} onconfirm={() => app.act(() => app.ledger!.startTournament(id))} />
  {:else if x.status === TournamentStatus.Running}
    <RoomSounds {room} {seats} out={order.length} />
    <ClockCard {room} {id} />
    <div role="status" aria-live="polite">
      {#if pending.conflict}
        <div class="notice">
          <p>{t("conflict", { n: pending.busts.length })}</p>
          <ul>{#each pending.busts as b}<li>{t("confirmOut", { name: name(b.entryIdx) })}</li>{/each}</ul>
          <button onclick={() => (kept = { base: x.order.length, busts: [] })}>{t("discard")}</button>
        </div>
      {:else if pending.busts.length}
        <div class="notice row spread">
          <span>{t("pending", { n: pending.busts.length })}</span>
          <button disabled={sending} onclick={() => { app.error = ""; void send(); }}>{sending ? t("sending") : t("sendNow")}</button>
        </div>
      {:else}<p class="soft">✓ {t("allRecorded")}</p>{/if}
    </div>

    {#if toMove.length}
      <div class="notice" role="alert">
        <strong>🔀 {t("moves")}</strong>
        <ul>{#each toMove as m (m.entryIdx)}<li>{t("moveTo", { name: name(m.entryIdx), table: m.table, seat: m.seat })}</li>{/each}</ul>
        <button onclick={() => (toMove = [])}>{t("movesDone")}</button>
      </div>
    {/if}

    {#if playing.length > 1 && !pending.conflict}
      <section class="card bust">
        {#if out === null}
          <h2 style="margin-top: 0"><span aria-hidden="true">☠</span> {t("whoOut")}</h2>
          <div class="picks">
            {#each playing as e (e.idx)}<button onclick={() => (out = e.idx)}>{name(e.idx)}</button>{/each}
          </div>
          <p class="soft small">{t("sameHand")}</p>
        {:else if by === null}
          <h2 style="margin-top: 0">{t("byWhom", { name: name(out) })}</h2>
          <div class="picks">
            {#each playing.filter((e) => e.idx !== out) as e (e.idx)}<button onclick={() => (by = e.idx)}>{name(e.idx)}</button>{/each}
            <button onclick={() => (by = NO_ELIMINATOR)}><em>{t("nobody")}</em></button>
          </div>
          {#if outIds.size}
            <details>
              <summary>{t("alreadyOut")}</summary>
              <div class="picks">
                {#each field.filter((e) => outIds.has(e.idx)) as e (e.idx)}<button onclick={() => (by = e.idx)}>{name(e.idx)}</button>{/each}
              </div>
            </details>
          {/if}
          <p><button onclick={() => (out = null)}>{t("back")}</button></p>
        {:else}
          <h2 style="margin-top: 0">{t("confirmOut", { name: name(out) })}</h2>
          <p>{t("confirmBy", { name: by === NO_ELIMINATOR ? t("nobody").toLowerCase() : name(by) })}</p>
          <div class="row">
            <button class="danger" onclick={confirmOut}>{t("confirm")}</button>
            <button onclick={() => (by = null)}>{t("back")}</button>
          </div>
        {/if}
      </section>
    {/if}

    {#if playing.length > 1}
      <h2>{t("tables")}</h2>
      <Tables {seats} {name} />
    {/if}

    {#if x.lateRegOpen}
      <h2>{t("noShow")}</h2>
      <p class="soft">{t("noShowHint")}</p>
      <div class="picks">
        {#each playing.filter((e) => !credited.has(e.idx)) as e (e.idx)}
          <button aria-pressed={absent.includes(e.idx)} onclick={() => toggle(e.idx)}>{name(e.idx)}</button>
        {/each}
      </div>
      {#if absent.length}
        <p>
          <Confirm label={t("removeN", { n: absent.length })} hint={absent.map(name).join(", ")} disabled={pending.busts.length > 0}
            onconfirm={async () => { if (await app.act(() => app.ledger!.markNoShow(id, absent))) absent = []; }} />
        </p>
      {/if}
      <h2>{t("closeReg")}</h2>
      <Confirm label={t("closeReg")} hint={t("closeRegHint")} onconfirm={() => app.act(() => app.ledger!.closeLateReg(id))} />
    {:else if playing.length === 1 && !pending.busts.length}
      <h2>{t("finish")}</h2>
      <Confirm label={t("finish")} hint={t("finishHint", { name: name(playing[0].idx) })} onconfirm={() => app.act(() => app.ledger!.finish(id, ZERO_HASH))} />
    {/if}

    {#if last}
      <h2>{t("history")}</h2>
      <ol class="small" reversed>
        {#each [...order].reverse() as o (o.entryIdx)}
          <li>{name(o.entryIdx)}{o.by === NO_ELIMINATOR ? "" : ` (${t("confirmBy", { name: name(o.by) })})`}</li>
        {/each}
      </ol>
      <Confirm label={t("undo")} hint={t("undoOf", { name: name(last.entryIdx) })} disabled={sending || pending.conflict} onconfirm={undo} />
    {/if}

  {:else if x.status === TournamentStatus.Finished}
    <p>{t("finished")}</p>
  {/if}

  {#if app.me?.account === x.director && x.status <= TournamentStatus.Running}
    <h2>{t("cancelT")}</h2>
    <label>{t("reason")}<input bind:value={reason} maxlength="500" /></label>
    <Confirm label={t("cancelT")} danger disabled={!reason.trim()} onconfirm={() => app.act(() => app.ledger!.cancelTournament(id, reason.trim()))} />
  {/if}
{/if}

<script lang="ts">
  // For a projector or a second window on the director's device: the clock comes from there.
  import { onMount } from "svelte";
  import { NO_ELIMINATOR, TournamentStatus } from "$ledger/types";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { inField, isDecided } from "$lib/club";
  import { format, untilBreak } from "$lib/clock";
  import { language, t } from "$lib/i18n.svelte";
  import { load, reconcile } from "$lib/pending";
  import { Room } from "$lib/room.svelte";
  import RoomSounds from "$lib/RoomSounds.svelte";
  import { moved, reachedFinal, type Seat } from "$lib/seating";

  const id = Number(page.params.id);
  const here = Room.exists(id);
  const room = new Room(id);
  const x = $derived(app.club.tournaments[id]);
  const name = (idx: number) => app.player(x.entries[idx].player);

  // Busts not sent yet count too: this is the same device.
  const store = `pending:${app.id}:${id}`;
  let kept = $state.raw(load(store));
  const pending = $derived(x ? reconcile(x.order, kept) : { busts: [], conflict: false });
  const unsent = $derived(pending.conflict ? [] : pending.busts);
  const order = $derived(x ? [...x.order, ...unsent] : []);
  const field = $derived(x ? x.entries.filter(inField).length : 0);
  const left = $derived(field - order.length);
  const seats = $derived(room.seats);
  const tables = $derived([...Map.groupBy(seats, (s) => s.table)]);
  const c = $derived(room.clock);
  const level = $derived(c.levels[c.index]);
  const next = $derived(c.levels[c.index + 1]);
  const rest = $derived(untilBreak(c, room.now));
  const winner = $derived(left === 1 && field > 1 ? x.entries.find((e) => inField(e) && !order.some((o) => o.entryIdx === e.idx)) : null);
  const number = (n: number) => n.toLocaleString(language() === "fr" ? "fr-FR" : "en-GB");

  onMount(() => {
    const stop = room.start();
    const follow = (e: StorageEvent) => e.key === store && (kept = load(store));
    window.addEventListener("storage", follow);
    const timer = setInterval(() => void app.refresh(), 3000);
    // Keep the screen on. The browser drops this whenever the page is hidden.
    const awake = () => void (!document.hidden && navigator.wakeLock?.request("screen").catch(() => {}));
    awake();
    document.addEventListener("visibilitychange", awake);
    return () => {
      stop();
      clearInterval(timer);
      window.removeEventListener("storage", follow);
      document.removeEventListener("visibilitychange", awake);
    };
  });

  // Browsers want a click before a page may make sound or fill the screen.
  let ready = $state(false);

  // Announcements, one after the other.
  type News = { seconds: number; title: string; lines: string[] };
  let news = $state.raw<News[]>([]);
  let before: { seats: Seat[]; out: number } | null = null;
  $effect(() => {
    const add: News[] = [];
    if (before) {
      const last = order.at(-1);
      if (last && order.length > before.out) {
        add.push({
          seconds: 5,
          title: name(last.entryIdx),
          lines: [last.by === NO_ELIMINATOR ? "" : t("outBy", { name: name(last.by) }), t("placeN", { n: field - order.length + 1 })],
        });
      }
      if (reachedFinal(before.seats, seats)) add.push({ seconds: 5, title: t("finalTable"), lines: [] });
      const moves = moved(before.seats, seats);
      if (moves.length) add.push({ seconds: 15, title: t("moves"), lines: moves.map((m) => t("moveTo", { name: name(m.entryIdx), table: m.table, seat: m.seat })) });
    }
    before = { seats, out: order.length };
    if (add.length) news = [...news, ...add];
  });
  $effect(() => {
    if (!news.length) return;
    const timer = setTimeout(() => (news = news.slice(1)), news[0].seconds * 1000);
    return () => clearTimeout(timer);
  });
</script>

{#if !x || !here || x.status === TournamentStatus.Cancelled}
  <p class="empty">{x ? t("screenElsewhere") : t("notFound")}</p>
{:else}
  <RoomSounds {room} {seats} out={order.length} />
  <div class="screen">
    <header>
      <span class="gold">{c.resting ? t("onBreak") : t("level", { n: c.index + 1 })}</span>
      <span><b>{left}</b> / {field} <small>{t("inPlay")}</small></span>
    </header>
    <div class="middle">
      {#if c.endsAt === null}<span class="paused">{t("pause")}</span>{/if}
      <div class={["time", { low: c.endsAt !== null && room.left < 60_000, off: c.endsAt === null }]} role="timer">{format(room.left)}</div>
      {#if c.resting}<div class="blinds green">{t("onBreak")}</div>
      {:else}
        <div class="blinds"><small>{t("blinds")}</small> {level.small} / {level.big}</div>
        {#if level.ante}<div class="info">{t("ante")} {level.ante}</div>{/if}
      {/if}
    </div>
    <div class="info">
      {#if next}<span>{t("nextLevel", { blinds: `${next.small} / ${next.big}`, n: next.minutes })}</span>{/if}
      {#if left > 0}<span>{t("average")} <b>{number(Math.round((field * room.stack) / left))}</b></span>{/if}
      {#if rest !== null}<span>{t("breakIn", { time: format(rest) })}</span>{/if}
    </div>
    <footer>
      {#each tables as [n, list] (n)}
        <div><b>{tables.length === 1 ? t("finalTable") : t("table", { n })}</b> {list.map((s) => name(s.entryIdx)).join(" · ")}</div>
      {/each}
    </footer>

    {#if news.length}
      <div class="over" role="status">
        <strong>{news[0].title}</strong>
        {#each news[0].lines as line}<p>{line}</p>{/each}
      </div>
    {:else if winner || isDecided(x)}
      <div class="over"><p>🏆 {t("winner")}</p><strong>{winner ? name(winner.idx) : ""}</strong></div>
    {/if}
    {#if !app.online}<p class="offline" role="status">{t("offline")}</p>{/if}
    {#if !ready}
      <button class="main unlock" onclick={() => { ready = true; void document.documentElement.requestFullscreen?.().catch(() => {}); }}>{t("unlock")}</button>
    {/if}
  </div>
{/if}

<style>
  .screen {
    position: fixed; inset: 0; display: flex; flex-direction: column; gap: 1.5vh; padding: clamp(0.75rem, 2.5vmin, 2.5rem); overflow: hidden; color: #fff;
    background: radial-gradient(ellipse 90% 70% at 50% 32%, #102a47, #081627 48%, #03070e); font-variant-numeric: tabular-nums;
  }
  header { display: flex; justify-content: space-between; font-size: min(4.5vw, 6vh); font-weight: 700; }
  .gold, b { color: #ffd24a; }
  small { font-size: 0.45em; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.75; }
  .middle { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .paused { padding: 0.1em 0.9em; border: 2px solid rgba(255, 210, 74, 0.5); border-radius: 99rem; color: #ffd24a; font-size: min(4vw, 5vh); font-weight: 800; letter-spacing: 0.3em; text-transform: uppercase; }
  .time { font-size: min(26vw, 38vh); font-weight: 800; line-height: 1; }
  .time.off { color: rgba(255, 255, 255, 0.55); }
  .time.low { color: #ff6b6b; }
  .blinds { font-size: min(11vw, 14vh); font-weight: 800; line-height: 1.1; color: #ffd24a; white-space: nowrap; }
  .blinds small { color: #fff; }
  .green { color: #34d399; text-transform: uppercase; }
  .info { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.3em 2.5em; font-size: min(3vw, 3.8vh); font-weight: 600; }
  footer { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem 1rem; max-height: 24vh; overflow: hidden; font-size: clamp(0.7rem, min(1.6vw, 2.4vh), 1.6rem); }
  footer div { padding: 0.4em 0.9em; border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 0.6em; background: rgba(255, 255, 255, 0.05); }
  .over { position: absolute; inset: 0; z-index: 2; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1vh; padding: 1rem; text-align: center; background: rgba(3, 7, 14, 0.94); }
  .over strong { font-size: min(9vw, 12vh); line-height: 1.1; color: #ffd24a; overflow-wrap: anywhere; }
  .over p { margin: 0; font-size: min(5vw, 6vh); font-weight: 700; }
  .offline { position: absolute; left: 50%; bottom: 0.5rem; transform: translateX(-50%); z-index: 3; margin: 0; padding: 0.3em 1em; border-radius: 99rem; background: #b91c1c; }
  .unlock { position: absolute; z-index: 3; top: 1rem; left: 50%; transform: translateX(-50%); }
  .unlock:hover:not(:disabled) { transform: translateX(-50%); }
</style>

<script lang="ts">
  // A tournament as a poster: big date, name, and how far it has got.
  import type { Snippet } from "svelte";
  import { TournamentStatus } from "$ledger/types";
  import { app } from "./app.svelte";
  import { inField, type Tournament } from "./club";
  import { dateParts, t, type Key } from "./i18n.svelte";
  let { x, level, eyebrow = "", children }: { x: Tournament; level: 1 | 2; eyebrow?: string; children?: Snippet } = $props();

  const d = $derived(x.startedAt === null ? null : dateParts(x.startedAt));
  const field = $derived(x.entries.filter(inField).length);
  const running = $derived(x.status === TournamentStatus.Running);
  const shown = $derived(running ? field - x.order.length : field);
</script>

<section class="poster">
  <div class="halo" aria-hidden="true"></div>
  <span class="suit" aria-hidden="true">♠</span>
  <div class="grid">
    <div class="date">
      {#if d}
        <span class="weekday">{d.weekday}</span>
        <span class="day">{d.day}</span>
        <span class="month">{d.month} <span class="soft">{d.year}</span></span>
        <span class="time">{d.time}</span>
      {:else}
        <span class="day" aria-hidden="true">♠</span>
        <span class="month">{t("upcoming")}</span>
      {/if}
    </div>
    <div class="content">
      {#if eyebrow}<p class="eyebrow">{eyebrow}</p>{/if}
      {#if !eyebrow || !running}<p class="meta"><span class={["pill", `st${x.status}`]}>{t(`st${x.status}` as Key)}</span></p>{/if}
      <svelte:element this={`h${level}`} class="title">
        {#if level === 1}{app.title(x)}{:else}<a href="/t/{x.id}">{app.title(x)}</a>{/if}
      </svelte:element>
      <p class="count">
        <strong>{shown}</strong>{#if running}<span>/ {field}</span>{/if}
        <span class="soft">{running ? t("inPlay") : field === 1 ? t("player1").replace("1 ", "") : t("players", { n: "" }).trim()}</span>
      </p>
      {#if running}<div class="track"><div style="width: {field ? (shown / field) * 100 : 0}%"></div></div>{/if}
      {@render children?.()}
    </div>
  </div>
</section>

<style>
  .poster { position: relative; overflow: hidden; border: 1px solid var(--line); border-radius: 1.5rem; background: var(--poster); box-shadow: var(--poster-shadow); }
  .halo { position: absolute; top: -3.75rem; right: -3.75rem; width: 20rem; height: 20rem; border-radius: 50%; background: radial-gradient(circle, rgba(245, 166, 35, 0.18), transparent 70%); filter: blur(40px); pointer-events: none; }
  .suit { position: absolute; right: -1.25rem; bottom: -2.5rem; font-size: clamp(9rem, 45vw, 17.5rem); line-height: 1; color: var(--watermark); pointer-events: none; user-select: none; }
  .grid { position: relative; display: grid; grid-template-columns: auto 1fr; gap: 1.25rem; padding: 1.5rem; align-items: center; }
  .date { display: flex; flex-direction: column; align-self: stretch; justify-content: center; padding-right: 1.25rem; border-right: 1px solid rgba(245, 166, 35, 0.25); }
  .weekday { font-size: 0.7rem; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: var(--accent-text); }
  .day { font: 400 clamp(3.25rem, 10vw, 5.25rem) / 0.95 var(--display); letter-spacing: -0.04em; }
  .month { margin-top: 0.25rem; font-size: 0.85rem; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; }
  .month .soft { font-weight: 400; }
  .time { margin-top: 0.6rem; font: 500 0.85rem var(--mono); color: var(--soft); }
  .content { min-width: 0; }
  .eyebrow { margin-bottom: 0.5rem; }
  .meta { margin: 0 0 0.4rem; }
  .title { margin: 0; font: 600 clamp(1.4rem, 4vw, 2.1rem) / 1.1 var(--display); letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .title a { text-decoration: none; }
  .count { display: flex; align-items: baseline; gap: 0.4rem; margin: 0.5rem 0; }
  .count strong { font: 500 1.7rem / 1 var(--display); color: var(--accent-text); }
  .track { height: 0.375rem; max-width: 22rem; margin-bottom: 0.75rem; border-radius: 99rem; background: var(--track); overflow: hidden; }
  .track div { height: 100%; border-radius: inherit; background: linear-gradient(90deg, #f5a623, #f2c94c 60%, #f5a623); box-shadow: 0 0 12px rgba(245, 166, 35, 0.45); transition: width 0.6s cubic-bezier(0.22, 1, 0.36, 1); }
  @media (min-width: 40rem) { .grid { gap: 2.5rem; padding: 2rem 2.5rem; } .date { padding-right: 2rem; min-width: 8rem; } }
</style>

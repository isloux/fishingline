<script lang="ts">
  import { following, format, jump, preceding, toggle, untilBreak } from "./clock";
  import Confirm from "./Confirm.svelte";
  import { t } from "./i18n.svelte";
  import type { Room } from "./room.svelte";
  import SoundSettings from "./SoundSettings.svelte";
  let { room, id }: { room: Room; id: number } = $props();

  const c = $derived(room.clock);
  const level = $derived(c.levels[c.index]);
  const next = $derived(c.levels[c.index + 1]);
  const rest = $derived(untilBreak(c, room.now));
  const on = $derived(c.endsAt !== null);
</script>

<section class={["card", "clock", { rest: c.resting }]} aria-label={t("clock")}>
  <p class="level">{c.resting ? t("onBreak") : t("level", { n: c.index + 1 })}</p>
  <p class={["time", { low: on && room.left < 60_000, off: !on }]} role="timer">{format(room.left)}</p>
  {#if !c.resting}
    <p class="blinds">{level.small} / {level.big}{#if level.ante}<span class="soft small"> · {t("ante")} {level.ante}</span>{/if}</p>
  {/if}
  <p class="soft small">
    {#if next}{t("nextLevel", { blinds: `${next.small} / ${next.big}`, n: next.minutes })}{:else}{t("lastLevel")}{/if}
    {#if rest !== null}· {t("breakIn", { time: format(rest) })}{/if}
  </p>
  <div class="row controls">
    <button class="main" disabled={!on && room.left === 0} onclick={() => room.act(toggle)}>{on ? `⏸ ${t("pause")}` : `▶ ${t("play")}`}</button>
    <a class="button" href="/t/{id}/screen" target="_blank">{t("bigScreen")}</a>
  </div>
  <details>
    <summary>{t("roomSettings")}</summary>
      <div class="row">
        <Confirm label={t("prevLevel")} disabled={!preceding(c)} onconfirm={() => room.act((x, now) => jump(x, preceding(x), now))} />
        <Confirm label={t("nextLevelButton")} disabled={!following(c)} onconfirm={() => room.act((x, now) => jump(x, following(x), now))} />
      </div>
    <SoundSettings />
  </details>
</section>

<style>
  .clock { text-align: center; }
  .rest { border-color: rgba(34, 197, 94, 0.5); background: rgba(34, 197, 94, 0.08); }
  .level { margin: 0; font-weight: 600; color: var(--soft); text-transform: uppercase; letter-spacing: 0.12em; font-size: 0.85rem; }
  .time { margin: 0; font: 700 clamp(3.5rem, 18vw, 5.5rem) / 1.1 var(--mono); letter-spacing: 0.02em; }
  .time.off { color: var(--soft); }
  .time.low { color: var(--danger-text); }
  .blinds { font: 600 1.7rem/1.2 var(--display); color: var(--accent-text); }
  .controls { justify-content: center; margin: 1rem 0; }
  details { text-align: left; }
  summary { color: var(--soft); }
</style>

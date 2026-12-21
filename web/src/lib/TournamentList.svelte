<script lang="ts">
  import { app } from "./app.svelte";
  import { inField, type Tournament } from "./club";
  import { t, type Key } from "./i18n.svelte";
  import Icon from "./Icon.svelte";
  let { tournaments }: { tournaments: Tournament[] } = $props();
  // Not started first, then the most recent.
  const sorted = $derived(
    [...tournaments].sort((a, b) => (b.startedAt ?? Infinity) - (a.startedAt ?? Infinity) || b.id - a.id)
  );
  const size = (x: Tournament) => {
    const n = x.entries.filter(inField).length;
    return n === 1 ? t("player1") : t("players", { n });
  };
</script>

<ul class="list">
  {#each sorted as x (x.id)}
    <li class="result">
      <div>
        <div class="when">{app.when(x)}</div>
        <a href="/t/{x.id}">{app.title(x)}</a>
        <div class="soft small">{size(x)}</div>
      </div>
      <span class={["pill", `st${x.status}`]}>{t(`st${x.status}` as Key)}</span>
      <span class="arrow"><Icon name="arrow" size="1.1rem" /></span>
    </li>
  {:else}
    <li class="empty">{t("none")}</li>
  {/each}
</ul>

<style>
  .result { position: relative; display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 0.875rem; }
  @media (max-width: 39.99rem) {
    .result { grid-template-columns: 1fr auto; row-gap: 0.4rem; }
    .pill { grid-area: 2 / 1; justify-self: start; }
    .arrow { grid-area: 1 / 2 / span 2; }
  }
  .when { font: 500 0.8rem var(--mono); letter-spacing: 0.04em; text-transform: uppercase; color: var(--accent-text); }
  a { font: 600 clamp(1.15rem, 2.2vw, 1.35rem) / 1.25 var(--display); letter-spacing: -0.01em; text-decoration: none; }
  a::after { content: ""; position: absolute; inset: 0; } /* the whole row is the link */
  .arrow { display: flex; color: var(--soft); transition: transform 0.25s, color 0.25s; }
  .result:hover .arrow { color: var(--accent-text); transform: translateX(3px); }
</style>

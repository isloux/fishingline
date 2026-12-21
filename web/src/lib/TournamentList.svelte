<script lang="ts">
  import { app } from "./app.svelte";
  import { inField, type Tournament } from "./club";
  import { t, type Key } from "./i18n.svelte";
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
    <li class="row spread">
      <div>
        <a href="/t/{x.id}"><strong>{app.title(x)}</strong></a>
        <div class="soft small">{app.when(x)} · {size(x)}</div>
      </div>
      <span class="small">{t(`st${x.status}` as Key)}</span>
    </li>
  {:else}
    <li class="soft">{t("none")}</li>
  {/each}
</ul>

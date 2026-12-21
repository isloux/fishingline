<script lang="ts">
  // What the director prepares before the start. Kept in this browser only.
  import { onMount } from "svelte";
  import { TournamentStatus } from "$ledger/types";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { inField } from "$lib/club";
  import { t } from "$lib/i18n.svelte";
  import { Room } from "$lib/room.svelte";
  import RoomSettings from "$lib/RoomSettings.svelte";
  import SoundSettings from "$lib/SoundSettings.svelte";
  import { sound } from "$lib/sound.svelte";

  const id = Number(page.params.id);
  const x = $derived(app.club.tournaments[id]);
  const room = new Room(id);
  onMount(() => sound.start());
  onMount(() => room.start());
</script>

{#if !x}
  <p>{t("notFound")}</p>
{:else}
  <p class="eyebrow"><a href="/t/{id}/run">{app.title(x)}</a></p>
  <h1>{t("setup")}</h1>
  {#if app.me?.account !== x.director}<p>{t("notDirector")}</p>
  {:else if x.status !== TournamentStatus.Registering}
    <p>{t("setupLocked")}</p>
    <p><a class="button" href="/t/{id}/run">{t("back")}</a></p>
  {:else}
    <p class="soft">{t("setupHint")}</p>
    <section class="card"><RoomSettings {room} players={x.entries.filter(inField).length} /></section>
    <section class="card"><SoundSettings /></section>
    <p><a class="button" href="/t/{id}/run">{t("back")}</a></p>
  {/if}
{/if}

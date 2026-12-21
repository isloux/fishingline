<script lang="ts">
  import "../app.css";
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { errorText, language, setLanguage, t } from "$lib/i18n.svelte";
  let { children } = $props();

  onMount(() => {
    void app.init();
    return app.poll();
  });
  $effect(() => void (document.documentElement.lang = language()));
  $effect(() => {
    page.url.pathname; // an error belongs to the page it happened on
    app.error = "";
  });
  const season = $derived(app.club.seasons.at(-1));
</script>

<svelte:head><title>{t("app")}</title></svelte:head>

<header>
  <nav class="row">
    <a href="/">{t("tournaments")}</a>
    {#if season}<a href="/seasons/{season.id}">{t("ranking")}</a>{/if}
    {#if app.me?.isSuperuser}<a href="/admin">{t("admin")}</a>{/if}
    <span class="gap"></span>
    <a class="who" href="/account">{app.me?.userId ? app.player(app.me.userId) : t("signIn")}</a>
    <button
      class="lang"
      onclick={() => setLanguage(language() === "fr" ? "en" : "fr")}
      lang={language() === "fr" ? "en" : "fr"}
      aria-label={language() === "fr" ? "English" : "Français"}>{language() === "fr" ? "EN" : "FR"}</button>
  </nav>
</header>

<main>
  {#if !app.online && app.ready}<p class="notice" role="status">{t("offline")}</p>{/if}
  {#if app.error}
    <div class="notice row spread" role="alert">
      <span>{errorText(app.error)}</span>
      <button onclick={() => (app.error = "")}>{t("close")}</button>
    </div>
  {/if}
  {#if app.ready}
    {@render children()}
  {:else if app.online}
    <p class="soft">{t("loading")}</p>
  {:else}
    <p>{t("noConfig")}</p>
    <button onclick={() => app.init()}>{t("retry")}</button>
  {/if}
</main>

<style>
  header { background: var(--card); border-bottom: 1px solid var(--line); }
  nav { max-width: 46rem; margin: 0 auto; padding: 0.4rem 1rem; column-gap: 0.9rem; flex-wrap: nowrap; }
  nav a { padding: 0.6rem 0.2rem; font-weight: 600; font-size: 0.95rem; text-decoration: none; white-space: nowrap; }
  .who { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .gap { flex: 1; }
  .lang { border: 0; font-weight: 400; padding: 0.5rem; color: var(--soft); background: none; }
</style>

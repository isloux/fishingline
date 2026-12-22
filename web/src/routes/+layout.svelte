<script lang="ts">
  import "../app.css";
  import { onMount } from "svelte";
  import { TournamentStatus } from "$ledger/types";
  import { page } from "$app/state";
  import { app } from "$lib/app.svelte";
  import { errorText, language, setLanguage, t } from "$lib/i18n.svelte";
  import Icon, { type IconName } from "$lib/Icon.svelte";
  import { isLight, toggleTheme } from "$lib/theme.svelte";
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
  // The tournament this visitor is directing, one tap away.
  const directing = $derived(
    app.me &&
      (app.club.tournaments.findLast((x) => x.director === app.me!.account && x.status === TournamentStatus.Running) ??
        app.club.tournaments.find((x) => x.director === app.me!.account && x.status === TournamentStatus.Registering))
  );
  const items = $derived.by(() => {
    const out: { href: string; label: string; icon: IconName; active: boolean }[] = [];
    const path = page.url.pathname;
    const add = (href: string, label: string, icon: IconName, active = path.startsWith(href)) => out.push({ href, label, icon, active });
    add("/", t("home"), "home", path === "/");
    if (season) add(`/seasons/${season.id}`, t("ranking"), "trophy", path.startsWith("/seasons"));
    add("/stats", t("stats"), "chart");
    if (directing) add(`/t/${directing.id}/run`, t("live"), "live", path.endsWith("/run"));
    if (app.me?.isSuperuser) add("/admin", t("admin"), "admin");
    return out;
  });
  const me = $derived(app.me?.userId ? app.player(app.me.userId) : t("signIn"));
  // The big screen shows nothing but the clock.
  const bare = $derived(page.url.pathname.endsWith("/screen"));
  const atAccount = $derived(page.url.pathname === "/account");
</script>

<svelte:head><title>{t("app")}</title></svelte:head>

{#if !bare}
<nav class="top" aria-label={t("app")}>
  <a class="brand" href="/" aria-label={t("app")}><img src="/logo.jpg" alt="" width="56" height="56" /><span>{t("app")}</span></a>
  {#each items as i (i.icon)}
    <a class="pill-link" href={i.href} aria-current={i.active ? "page" : undefined}>{i.label}</a>
  {/each}
  <span class="gap"></span>
  <button class="tool" onclick={() => setLanguage(language() === "fr" ? "en" : "fr")} lang={language() === "fr" ? "en" : "fr"}
    aria-label={language() === "fr" ? "English" : "Français"}>{language() === "fr" ? "EN" : "FR"}</button>
  <button class="tool" onclick={toggleTheme} aria-label={isLight() ? t("darkTheme") : t("lightTheme")}><Icon name={isLight() ? "moon" : "sun"} size="1.6rem" /></button>
  <a class="who" href="/account" aria-current={atAccount ? "page" : undefined}><Icon name="user" size="1.6rem" /><span>{me}</span></a>
</nav>

{#if app.me}<img class="watermark" src="/logo.jpg" alt="" />{/if}
{/if}

<main class={{ home: page.url.pathname === "/" }}>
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

{#if !bare}
<nav class="bottom" aria-label={t("app")}>
  {#each items as i (i.icon)}
    <a href={i.href} aria-current={i.active ? "page" : undefined}><Icon name={i.icon} /><span>{i.label}</span></a>
  {/each}
  <a href="/account" aria-current={atAccount ? "page" : undefined}><Icon name="user" /><span>{me}</span></a>
</nav>
{/if}

<style>
  main { position: relative; z-index: 1; max-width: 56rem; margin: 0 auto; padding: 1.5rem 1rem calc(6rem + env(safe-area-inset-bottom, 0px)); }
  main.home { max-width: 80rem; }
  .watermark { position: fixed; inset: 0; margin: auto; width: min(37.5rem, 90vw); height: auto; border-radius: 50%; opacity: 0.03; pointer-events: none; }
  nav a { text-decoration: none; }

  .top { display: none; align-items: center; gap: 0.25rem; height: 6rem; padding: 0 2rem; border-bottom: 1px solid var(--line); }
  .brand { display: flex; align-items: center; gap: 0.75rem; margin-right: 1.5rem; font-size: 1.5rem; font-weight: 700; }
  @media (max-width: 89.99rem) { .brand span { display: none; } }
  .brand img { display: block; border-radius: 50%; box-shadow: 0 0 0 1px rgba(245, 166, 35, 0.3); }
  .pill-link { padding: 0.65rem 1.1rem; border-radius: 1rem; font-size: 1.25rem; font-weight: 500; color: var(--soft); transition: background 0.2s, color 0.2s; }
  .pill-link:hover { background: var(--secondary); color: var(--text); }
  .pill-link[aria-current] { background: var(--accent); color: #1a1200; font-weight: 700; box-shadow: 0 0 12px rgba(245, 166, 35, 0.25); }
  .gap { flex: 1; }
  .tool { border: 0; background: none; color: var(--soft); min-width: 3rem; padding: 0.5rem; }
  .who { display: flex; align-items: center; gap: 0.5rem; max-width: 14rem; padding: 0.5rem; font-weight: 500; color: var(--soft); }
  .who span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .who[aria-current] { color: var(--accent-text); }

  .bottom {
    position: fixed; inset: auto 0 0; z-index: 50; display: flex; height: calc(4rem + env(safe-area-inset-bottom, 0px)); padding-bottom: env(safe-area-inset-bottom, 0px);
    border-top: 1px solid var(--line); background: color-mix(in srgb, var(--bg) 95%, transparent); backdrop-filter: blur(12px);
  }
  .bottom a { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.25rem; padding: 0 0.15rem; color: var(--soft); }
  .bottom span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.7rem; line-height: 1.2; font-weight: 500; }
  .bottom a[aria-current] { color: var(--accent-text); }
  .bottom a[aria-current] span { font-weight: 700; }

  @media (min-width: 64rem) {
    .top { display: flex; }
    .bottom { display: none; }
    main { padding: 2rem 2rem 4rem; }
  }
</style>

<script lang="ts">
  import type { ContractLedger } from "$ledger/contract/contractLedger";
  import type { HttpLedger } from "$ledger/http/httpLedger";
  import { app } from "$lib/app.svelte";
  import Confirm from "$lib/Confirm.svelte";
  import { language, setLanguage, t } from "$lib/i18n.svelte";
  import { isLight, toggleTheme } from "$lib/theme.svelte";

  let username = $state("");
  let password = $state("");
  let next = $state("");
  let isNew = $state(false);
  let key = $state("");
  let shown = $state(false);
  let done = $state(false);

  const http = () => app.ledger as HttpLedger;
  const chain = () => app.ledger as ContractLedger;

  async function enter(e: SubmitEvent) {
    e.preventDefault();
    const ok = await app.act(() => (isNew ? http().signUp(username.trim(), password) : http().signIn(username.trim(), password)));
    if (ok) await app.refreshMe();
    password = "";
  }
  async function change(e: SubmitEvent) {
    e.preventDefault();
    done = await app.act(() => http().changePassword(password, next));
    password = next = "";
  }
  async function claim(e: SubmitEvent) {
    e.preventDefault();
    if (await app.act(() => chain().claimUsername(username.trim()))) await app.refreshMe();
  }
</script>

<div class="account">
<h1>{t("account")}</h1>
{#if app.me?.userId}
  <p>{t("signedInAs", { name: app.player(app.me.userId) })}. <a href="/players/{app.me.userId}">{t("playerResults")}</a></p>
{/if}

{#if app.ledger?.kind === "sqlite"}
  {#if !app.me}
    <form class="card" onsubmit={enter}>
      <h2 style="margin-top: 0">{isNew ? t("signUp") : t("signIn")}</h2>
      <label>{t("username")}<input bind:value={username} autocomplete="username" autocapitalize="none" required /></label>
      {#if isNew}<p class="soft small">{t("usernameHint")}</p>{/if}
      <label>{t("password")}<input type="password" bind:value={password} autocomplete={isNew ? "new-password" : "current-password"} required /></label>
      {#if isNew}<p class="soft small">{t("passwordHint")}</p>{/if}
      <div class="row">
        <button class="main" disabled={app.busy}>{isNew ? t("signUp") : t("signIn")}</button>
        <button type="button" onclick={() => (isNew = !isNew)}>{isNew ? t("haveAccount") : t("noAccount")}</button>
      </div>
    </form>
  {:else}
    <button disabled={app.busy} onclick={async () => { if (await app.act(() => http().signOut())) app.me = null; }}>{t("signOut")}</button>
    <form class="card" onsubmit={change}>
      <h2 style="margin-top: 0">{t("changePassword")}</h2>
      <label>{t("currentPassword")}<input type="password" bind:value={password} autocomplete="current-password" required /></label>
      <label>{t("newPassword")}<input type="password" bind:value={next} autocomplete="new-password" required /></label>
      <button disabled={app.busy}>{t("changePassword")}</button>
      {#if done}<p role="status">{t("done")}</p>{/if}
    </form>
  {/if}
{:else if !app.me}
  <div class="card">
    <p>{t("keyIntro")}</p>
    <button class="main" disabled={app.busy} onclick={() => app.act(() => app.useKey(null))}>{t("makeKey")}</button>
  </div>
  <form class="card" onsubmit={async (e) => { e.preventDefault(); await app.act(() => app.useKey(key)); key = ""; }}>
    <h2 style="margin-top: 0">{t("importKey")}</h2>
    <label>{t("key")}<input type="password" bind:value={key} autocomplete="off" required /></label>
    <button disabled={app.busy}>{t("useKey")}</button>
  </form>
{:else}
  {#if !app.me.userId}
    <form class="card" onsubmit={claim}>
      <label>{t("username")}<input bind:value={username} autocapitalize="none" autocomplete="off" required /></label>
      <p class="soft small">{t("usernameHint")}</p>
      <button class="main" disabled={app.busy}>{t("claim")}</button>
    </form>
  {/if}
  <div class="card">
    <h2 style="margin-top: 0">{t("backup")}</h2>
    <p>{t("backupHint")}</p>
    {#if shown}<p><code style="overflow-wrap: anywhere">{app.key}</code></p>
    {:else}<button onclick={() => (shown = true)}>{t("showKey")}</button>{/if}
    <p class="soft small">{t("address")}: <code style="overflow-wrap: anywhere">{app.me.account}</code></p>
    <Confirm label={t("forgetKey")} hint={t("forgetHint")} danger onconfirm={() => app.act(() => app.forgetKey())} />
  </div>
{/if}

<div class="card">
  <p class="eyebrow">{t("display")}</p>
  <div class="row">
    <button onclick={() => setLanguage(language() === "fr" ? "en" : "fr")} lang={language() === "fr" ? "en" : "fr"}>
      {language() === "fr" ? "English" : "Français"}
    </button>
    <button onclick={toggleTheme}>{isLight() ? t("darkTheme") : t("lightTheme")}</button>
  </div>
</div>
</div>

<style>
  .account { max-width: 28rem; margin: 0 auto; }
  h1 { text-align: center; }
  form.card { padding: 2rem 1.75rem; border-radius: 1rem; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25); }
</style>

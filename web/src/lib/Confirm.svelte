<script lang="ts">
  // A button that asks once more before acting.
  import { app } from "./app.svelte";
  import { t } from "./i18n.svelte";
  let {
    label, hint = "", danger = false, disabled = false, onconfirm,
  }: { label: string; hint?: string; danger?: boolean; disabled?: boolean; onconfirm: () => unknown } = $props();
  let asking = $state(false);
</script>

{#if asking}
  <div class="card" role="group" aria-label={label}>
    <p><strong>{label}</strong></p>
    <p class="soft">{hint || t("sure")}</p>
    <div class="row">
      <button class="main" disabled={app.busy} onclick={async () => { await onconfirm(); asking = false; }}>{t("confirm")}</button>
      <button disabled={app.busy} onclick={() => (asking = false)}>{t("back")}</button>
    </div>
  </div>
{:else}
  <button class={{ danger }} disabled={disabled || app.busy} onclick={() => (asking = true)}>{label}</button>
{/if}

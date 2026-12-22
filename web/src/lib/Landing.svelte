<script lang="ts">
  import { t } from "./i18n.svelte";
  // Left, delay, size and colour of each floating suit.
  const gold = "rgba(245, 166, 35, 0.25)", red = "rgba(192, 57, 43, 0.3)", yellow = "rgba(242, 201, 76, 0.22)", white = "rgba(255, 255, 255, 0.12)";
  const suits = [
    ["♠", 5, 0, 3.5, gold], ["♥", 18, 2.5, 2.8, red], ["♦", 32, 6, 3, yellow], ["♣", 48, 1, 4, white],
    ["♠", 62, 8, 2.5, gold], ["♥", 78, 4, 3.2, red], ["♦", 12, 12, 2.6, yellow], ["♣", 72, 7, 3.8, white],
    ["♠", 42, 15, 2.2, gold], ["♥", 88, 3, 2.4, red], ["♦", 25, 10, 3.4, yellow], ["♣", 55, 13, 4.5, white],
  ] as const;
</script>

<section>
  <div class="suits" aria-hidden="true">
    {#each suits as [s, left, delay, size, color]}
      <span style="left: {left}%; animation-delay: {delay}s; font-size: clamp(1.2rem, {size * 1.2}vw, {size}rem); color: {color}">{s}</span>
    {/each}
  </div>
  <div class="hero">
    <img src="/logo.jpg" alt="" width="176" height="176" />
    <p class="badge"><span>♦</span> {t("welcome")} <span>♦</span></p>
    <h1>{t("app")} <span>{t("clubName")}</span></h1>
    <a class="button main" href="/account">{t("signIn")}</a>
  </div>
</section>

<style>
  section {
    position: relative; overflow: hidden; display: grid; place-items: center; min-height: min(70dvh, 40rem); padding: 3rem 1rem;
    margin: -1.5rem calc(50% - 50vw) 1.5rem; text-align: center; color: #fff;
    background: radial-gradient(ellipse 80% 60% at 50% 40%, rgba(27, 58, 92, 0.5), transparent 70%), linear-gradient(180deg, #080f1d, #0d1b2a);
  }
  @media (min-width: 64rem) { section { margin-top: -2rem; } }
  .hero { position: relative; animation: rise 1s cubic-bezier(0.16, 1, 0.3, 1) both; }
  img { width: clamp(7rem, 24vw, 11rem); height: auto; border-radius: 50%; box-shadow: 0 0 60px rgba(245, 166, 35, 0.3), 0 0 0 2px rgba(245, 166, 35, 0.3); animation: glow 4s ease-in-out infinite alternate; }
  .badge { width: fit-content; margin: 1.5rem auto 1rem; padding: 0.4rem 1rem; border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 99rem; background: rgba(255, 255, 255, 0.05); font-size: 0.7rem; font-weight: 500; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(255, 255, 255, 0.8); }
  .badge span, h1 span { color: #f5a623; }
  h1 { margin: 0 0 1.75rem; font-size: clamp(2.75rem, 11vw, 5rem); font-weight: 900; line-height: 0.95; letter-spacing: -0.03em; }
  h1 span { display: block; margin-top: 0.75rem; font-size: clamp(0.9rem, 3.2vw, 1.5rem); font-weight: 600; letter-spacing: 0.12em; line-height: 1.3; text-transform: uppercase; }
  .suits span { position: absolute; bottom: 0; opacity: 0; animation: float 18s infinite linear; text-shadow: 0 0 20px currentColor; }
  @keyframes float { 0% { transform: translateY(10vh); opacity: 0; } 5%, 80% { opacity: 1; } 100% { transform: translateY(-80vh) rotate(360deg); opacity: 0; } }
  @keyframes glow { from { filter: drop-shadow(0 0 20px rgba(245, 166, 35, 0.15)); } to { filter: drop-shadow(0 0 40px rgba(245, 166, 35, 0.4)); } }
  @keyframes rise { from { opacity: 0; transform: translateY(30px); } }
</style>

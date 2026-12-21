/** Sounds for the room, played by one window of the director's device. */
export const SOUNDS = ["end-of-level", "end-of-break", "elimination", "final-table", "winner"] as const;
export type Sound = (typeof SOUNDS)[number];
type Settings = Record<Sound, { on: boolean; volume: number }>;

function load(): Settings {
  let saved: any = {};
  try {
    saved = JSON.parse(localStorage.getItem("sounds") ?? "{}") ?? {};
  } catch {
    // unreadable: use the defaults
  }
  return Object.fromEntries(
    SOUNDS.map((s) => {
      const v = Number(saved[s]?.volume ?? 100);
      return [s, { on: saved[s]?.on !== false, volume: v >= 0 && v <= 200 ? v : 100 }];
    })
  ) as Settings;
}

class Player {
  settings = $state(load());
  #context: AudioContext | null = null;
  #buffers = new Map<Sound, AudioBuffer>();
  #speaking = false;

  save() {
    localStorage.setItem("sounds", JSON.stringify(this.settings));
  }

  /** Gets ready to play for as long as a page is open. */
  start(): () => void {
    this.#context ??= new AudioContext();
    const context = this.#context;
    for (const s of SOUNDS) {
      if (this.#buffers.has(s)) continue;
      fetch(`/sounds/${s}.mp3`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((b) => context.decodeAudioData(b))
        .then((b) => this.#buffers.set(s, b))
        .catch((e) => console.warn("sound", s, e));
    }
    const closing = new AbortController();
    let release = () => {};
    // The window used last speaks; the others keep quiet, so nothing is heard twice.
    const speak = () => {
      if (this.#speaking || document.hidden || context.state !== "running") return;
      this.#speaking = true;
      void navigator.locks
        ?.request("speaker", { steal: true }, () => new Promise<void>((done) => (release = done)))
        .catch(() => {})
        .finally(() => (this.#speaking = false));
    };
    // Browsers stay silent until the page has been touched.
    const unlock = () => void context.resume().then(() => speak());
    const { signal } = closing;
    document.addEventListener("pointerdown", unlock, { signal });
    document.addEventListener("keydown", unlock, { signal });
    document.addEventListener("visibilitychange", speak, { signal });
    window.addEventListener("storage", (e) => e.key === "sounds" && (this.settings = load()), { signal });
    speak();
    return () => {
      closing.abort();
      release();
    };
  }

  play(s: Sound) {
    if (this.#speaking && this.settings[s].on) this.test(s);
  }
  test(s: Sound) {
    const buffer = this.#buffers.get(s);
    if (!buffer || this.#context?.state !== "running") return;
    const source = this.#context.createBufferSource();
    const gain = this.#context.createGain();
    source.buffer = buffer;
    gain.gain.value = this.settings[s].volume / 100;
    source.connect(gain).connect(this.#context.destination);
    source.start();
  }
}
export const sound = new Player();

<script lang="ts">
  // Draws nothing: turns what happens in the room into sounds.
  import { onMount } from "svelte";
  import type { Room } from "./room.svelte";
  import { reachedFinal, type Seat } from "./seating";
  import { sound } from "./sound.svelte";
  let { room, seats, out }: { room: Room; seats: Seat[]; out: number } = $props();

  onMount(() => sound.start());

  let phase: { index: number; resting: boolean } | null = null;
  $effect(() => {
    const { index, resting, endsAt } = room.clock;
    if (phase && endsAt !== null && (index > phase.index || (index === phase.index && resting && !phase.resting))) {
      sound.play(phase.resting ? "end-of-break" : "end-of-level");
    }
    phase = { index, resting };
  });

  let before: { seats: Seat[]; out: number } | null = null;
  $effect(() => {
    if (before && out > before.out) {
      sound.play("elimination");
      if (seats.length === 1) sound.play("winner");
      else if (reachedFinal(before.seats, seats)) setTimeout(() => sound.play("final-table"), 4000);
    }
    before = { seats, out };
  });
</script>

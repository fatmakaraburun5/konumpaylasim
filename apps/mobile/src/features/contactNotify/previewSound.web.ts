/** Faz 15 web önizleme: seçilen sesi tarayıcıda çalar (dosyalar pakete gömülü değil; kısa bir ton üretilir). */
import type { ContactSound } from '@konum/core';

const NOTES: Record<ContactSound, number[]> = {
  default: [880],
  konum_chime: [1046.5, 1318.5],
  konum_bell: [880],
  konum_pulse: [740, 740, 988],
};

export function previewContactSound(s: ContactSound): void {
  try {
    const Ctx = (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    NOTES[s].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      const t = ctx.currentTime + i * 0.18;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (s === 'konum_bell' ? 1 : 0.35));
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 1.1);
    });
  } catch {
    // ses yoksa sessiz
  }
}

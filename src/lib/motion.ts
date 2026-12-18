import { gsap } from 'gsap';
import { useGSAP } from '@gsap/react';
import Lenis from 'lenis';

gsap.registerPlugin(useGSAP);

const reducedQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

/** True when the user asked the system for less motion. Checked at call time, so it follows changes. */
export function reducedMotion(): boolean {
  return reducedQuery?.matches ?? false;
}

export const EASE = 'power2.out';

let active: Lenis | null = null;

/**
 * Smooth wheel scrolling for the page itself. On desktop the layout fits the viewport and
 * each panel scrolls on its own, so Lenis has nothing to do there; it only matters on
 * narrower screens where the whole page scrolls. Panels that scroll independently carry
 * `data-lenis-prevent`, so they keep native scrolling. Touch scrolling stays native (Lenis
 * leaves it alone by default). Lenis is driven by GSAP's ticker, so the app has a single
 * animation-frame loop.
 */
export function startSmoothScroll(): () => void {
  if (reducedMotion()) return () => {};
  const lenis = new Lenis({ autoRaf: false, lerp: 0.14, wheelMultiplier: 1 });
  active = lenis;
  const tick = (time: number) => lenis.raf(time * 1000);
  gsap.ticker.add(tick);
  return () => {
    gsap.ticker.remove(tick);
    lenis.destroy();
    if (active === lenis) active = null;
  };
}

/** Pauses page smooth scrolling while a modal dialog owns scrolling. */
export function pauseSmoothScroll(paused: boolean) {
  if (paused) active?.stop();
  else active?.start();
}

export { gsap, useGSAP };

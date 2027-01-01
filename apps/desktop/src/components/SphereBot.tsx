import { memo, useEffect, useRef } from "react";
import type { BotMood, SphereFinish } from "@agente-proactivo/shared";

interface SphereBotProps {
  mood: BotMood;
  finish: SphereFinish;
  onActivate?: () => void;
  menuOpen?: boolean;
  name?: string;
}

interface FinishPalette {
  top: string;
  mid: string;
  bot: string;
  rim: string;
  bounce: string;
  stroke: string;
  eye: string;
  cheek: string;
  orbit: string;
  pearl: string;
  liquid: boolean;
}

const FINISHES: Record<SphereFinish, FinishPalette> = {
  obsidiana: {
    top: "#34343c",
    mid: "#1c1c21",
    bot: "#101013",
    rim: "rgba(255,255,255,0.18)",
    bounce: "rgba(255,255,255,0.14)",
    stroke: "rgba(24,24,27,0.18)",
    eye: "#fafaf9",
    cheek: "rgba(251,146,120,0.45)",
    orbit: "rgba(24,24,27,0.28)",
    pearl: "#18181b",
    liquid: false,
  },
  porcelana: {
    top: "#ffffff",
    mid: "#f3f2ee",
    bot: "#dedcd5",
    rim: "rgba(255,255,255,0.95)",
    bounce: "rgba(255,255,255,0.65)",
    stroke: "rgba(24,24,27,0.14)",
    eye: "#18181b",
    cheek: "rgba(234,118,92,0.38)",
    orbit: "rgba(24,24,27,0.22)",
    pearl: "#18181b",
    liquid: false,
  },
  grafito: {
    top: "#585862",
    mid: "#3a3a42",
    bot: "#24242a",
    rim: "rgba(255,255,255,0.28)",
    bounce: "rgba(255,255,255,0.18)",
    stroke: "rgba(24,24,27,0.16)",
    eye: "#ffffff",
    cheek: "rgba(251,146,120,0.4)",
    orbit: "rgba(24,24,27,0.26)",
    pearl: "#27272a",
    liquid: false,
  },
  aurora: {
    top: "#f0f7ff",
    mid: "#7cb7f0",
    bot: "#2a6bb8",
    rim: "rgba(255,255,255,0.55)",
    bounce: "rgba(219,238,255,0.45)",
    stroke: "rgba(42,107,184,0.22)",
    eye: "#ffffff",
    cheek: "rgba(255,255,255,0.38)",
    orbit: "rgba(42,107,184,0.34)",
    pearl: "#2a6bb8",
    liquid: true,
  },
};

const R = 21.5;
const SPRITE_PAD = 3;
const SPRITE_SIZE = Math.ceil((R + SPRITE_PAD) * 2);

const bodySpriteCache = new Map<string, HTMLCanvasElement>();

function getStaticBodySprite(
  finish: SphereFinish,
  fin: FinishPalette,
  isDarkTheme: boolean,
  dpr: number,
): HTMLCanvasElement | null {
  if (fin.liquid || typeof document === "undefined") return null;
  const key = `${finish}|${isDarkTheme ? "d" : "l"}|${dpr}`;
  const cached = bodySpriteCache.get(key);
  if (cached) return cached;

  const off = document.createElement("canvas");
  off.width = Math.ceil(SPRITE_SIZE * dpr);
  off.height = Math.ceil(SPRITE_SIZE * dpr);
  const octx = off.getContext("2d");
  if (!octx) return null;

  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.translate(SPRITE_SIZE / 2, SPRITE_SIZE / 2);

  const bodyGrad = octx.createRadialGradient(-7, -9, 2, 0, 0, R + 3);
  bodyGrad.addColorStop(0, fin.top);
  bodyGrad.addColorStop(0.58, fin.mid);
  bodyGrad.addColorStop(1, fin.bot);

  octx.beginPath();
  octx.arc(0, 0, R, 0, Math.PI * 2);
  octx.fillStyle = bodyGrad;
  octx.fill();

  const bounceGrad = octx.createRadialGradient(0, R * 0.88, 1, 0, R * 0.72, R * 0.75);
  bounceGrad.addColorStop(0, fin.bounce);
  bounceGrad.addColorStop(1, "rgba(255,255,255,0)");
  octx.beginPath();
  octx.arc(0, 0, R, 0, Math.PI * 2);
  octx.fillStyle = bounceGrad;
  octx.fill();

  const sphereStroke =
    isDarkTheme && finish !== "porcelana"
      ? "rgba(255, 255, 255, 0.16)"
      : fin.stroke;
  octx.beginPath();
  octx.arc(0, 0, R, 0, Math.PI * 2);
  octx.strokeStyle = sphereStroke;
  octx.lineWidth = 1;
  octx.stroke();

  octx.beginPath();
  octx.ellipse(-7.5, -10.2, 5.4, 2.6, -0.58, 0, Math.PI * 2);
  octx.fillStyle = fin.rim;
  octx.fill();

  bodySpriteCache.set(key, off);
  return off;
}

export const SphereBot = memo(function SphereBot({
  mood,
  finish,
  onActivate,
  menuOpen = false,
  name,
}: SphereBotProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const moodRef = useRef<BotMood>(mood);
  const finishRef = useRef<SphereFinish>(finish);
  const pointerRef = useRef({ x: 0, y: 0 });
  const pokeRef = useRef<() => void>(() => {});

  moodRef.current = mood;
  finishRef.current = finish;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const W = 112;
    const H = 78;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Cache bounce gradient for liquid (aurora) finish so we never reallocate it every frame
    const auroraBounceGrad = ctx.createRadialGradient(0, R * 0.88, 1, 0, R * 0.72, R * 0.75);
    auroraBounceGrad.addColorStop(0, FINISHES.aurora.bounce);
    auroraBounceGrad.addColorStop(1, "rgba(255,255,255,0)");

    // Track theme via MutationObserver instead of querying DOM dataset every frame
    let isDarkTheme =
      typeof document !== "undefined" &&
      document.documentElement.dataset.theme === "dark";
    const themeObs =
      typeof MutationObserver !== "undefined" && typeof document !== "undefined"
        ? new MutationObserver(() => {
            isDarkTheme = document.documentElement.dataset.theme === "dark";
          })
        : null;
    themeObs?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const anim = {
      x: W / 2,
      y: 35,
      scaleX: 1,
      scaleY: 1,
      tilt: 0,
      gazeX: 0,
      gazeY: 0,
      pokeY: 0,
      pokeVy: 0,
      pokeSmileTimer: 0,
      nextBlinkAt: performance.now() + 2200,
      blinkProgress: 0,
      doubleBlink: false,
      sparks: [] as Array<{ x: number; y: number; vx: number; vy: number; r: number; life: number }>,
      burst: [] as Array<{ x: number; y: number; vx: number; vy: number; r: number; life: number; color: string }>,
      zs: [] as Array<{ x: number; y: number; vx: number; vy: number; life: number; size: number }>,
      lastSpawnEmit: 0,
      lastZEmit: 0,
      lastMood: moodRef.current,
    };

    const emitBurst = (cx: number, cy: number, count: number, color: string) => {
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + Math.random() * 0.35;
        const spd = 1.1 + Math.random() * 1.4;
        anim.burst.push({
          x: cx + Math.cos(a) * 16,
          y: cy + Math.sin(a) * 16,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd - 0.35,
          r: 1.8 + Math.random() * 1.4,
          life: 1,
          color,
        });
      }
    };

    pokeRef.current = () => {
      anim.pokeVy = -165;
      anim.pokeSmileTimer = 0.7;
      emitBurst(
        anim.x,
        anim.y,
        7,
        finishRef.current === "aurora" ? "#2a6bb8" : "#18181b",
      );
    };

    // Only track mouse gaze on fine-pointer (desktop) devices and cache canvas center
    // to eliminate getBoundingClientRect() forced layout reflows on every mousemove.
    const isFinePointer =
      typeof window !== "undefined" &&
      (!window.matchMedia || window.matchMedia("(pointer: fine)").matches);
    let cachedCx = W / 2;
    let cachedCy = H / 2;
    let hasRect = false;

    const updateRect = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0) {
        cachedCx = rect.left + rect.width / 2;
        cachedCy = rect.top + rect.height / 2;
        hasRect = true;
      }
    };

    let lastMouseAt = 0;
    const onMouseMove = (e: MouseEvent) => {
      const now = e.timeStamp;
      if (now - lastMouseAt < 32) return;
      lastMouseAt = now;
      if (!hasRect) updateRect();
      if (!hasRect) return;
      pointerRef.current.x = Math.max(-1, Math.min(1, (e.clientX - cachedCx) / 320));
      pointerRef.current.y = Math.max(-1, Math.min(1, (e.clientY - cachedCy) / 240));
    };

    let resizeObs: ResizeObserver | null = null;
    if (isFinePointer) {
      updateRect();
      window.addEventListener("mousemove", onMouseMove, { passive: true });
      window.addEventListener("resize", updateRect, { passive: true });
      if (typeof ResizeObserver !== "undefined") {
        resizeObs = new ResizeObserver(updateRect);
        resizeObs.observe(canvas);
      }
    }

    let raf = 0;
    let running = false;
    let isInViewport = true;
    let prevNow = performance.now();
    let lastDrawNow = 0;
    const startTime = performance.now();

    const drawOrbitHalf = (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      rot: number,
      a0: number,
      a1: number,
      color: string,
    ) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, a0, a1);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    };

    const drawOrbitPearl = (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      rot: number,
      angle: number,
      color: string,
    ) => {
      const lx = Math.cos(angle) * rx;
      const ly = Math.sin(angle) * ry;
      const px = cx + lx * Math.cos(rot) - ly * Math.sin(rot);
      const py = cy + lx * Math.sin(rot) + ly * Math.cos(rot);
      ctx.beginPath();
      ctx.arc(px, py, 2.7, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };

    const frame = (now: number) => {
      if (!running) return;
      const m = moodRef.current;
      const isActiveMotion =
        m !== "idle" && m !== "paused" ||
        anim.blinkProgress > 0 ||
        anim.pokeSmileTimer > 0 ||
        Math.abs(anim.pokeY) > 0.15 ||
        Math.abs(anim.pokeVy) > 1.5 ||
        anim.sparks.length > 0 ||
        anim.burst.length > 0;

      // Adaptive cadence: 30fps on calm idle/paused, 60fps cap on active animations (never 120fps)
      const minInterval = isActiveMotion ? 16 : 33;
      if (lastDrawNow > 0 && now - lastDrawNow < minInterval - 1) {
        raf = requestAnimationFrame(frame);
        return;
      }
      lastDrawNow = now;

      const dt = Math.min(0.05, Math.max(0.001, (now - prevNow) / 1000));
      prevNow = now;
      const t = (now - startTime) / 1000;
      const finishId = finishRef.current;
      const fin = FINISHES[finishId] ?? FINISHES.obsidiana;
      const ptr = pointerRef.current;

      if (m !== anim.lastMood) {
        if (m === "success") {
          anim.pokeVy = -175;
          emitBurst(W / 2, 32, 11, "#16803c");
        } else if (m === "alert") {
          anim.pokeVy = -135;
        } else if (m === "spawning") {
          anim.pokeVy = -85;
        }
        anim.lastMood = m;
      }

      // Critically balanced tactile spring
      anim.pokeVy += (-260 * anim.pokeY - 18 * anim.pokeVy) * dt;
      anim.pokeY += anim.pokeVy * dt;
      if (anim.pokeSmileTimer > 0) {
        anim.pokeSmileTimer = Math.max(0, anim.pokeSmileTimer - dt);
      }

      let targetX = W / 2;
      let targetY = 35;
      let targetSX = 1;
      let targetSY = 1;
      let targetTilt = 0;
      let targetGX = 0;
      let targetGY = 0;

      if (m === "idle") {
        const floatWave = Math.sin(t * 2.5);
        targetX = W / 2 + ptr.x * 3.5;
        targetY = 34.5 + floatWave * 3.2 + ptr.y * 1.5;
        targetSX = 1 - floatWave * 0.028;
        targetSY = 1 + floatWave * 0.028;
        targetTilt = ptr.x * 0.09 + Math.sin(t * 1.15) * 0.035;
        targetGX = ptr.x * 5.2;
        targetGY = ptr.y * 3.2;
      } else if (m === "thinking") {
        targetX = W / 2 + Math.cos(t * 2.3) * 2.8;
        targetY = 33 + Math.sin(t * 3.6) * 2.6;
        targetSX = 1.02;
        targetSY = 0.98;
        targetTilt = Math.sin(t * 2.2) * 0.12;
        targetGX = Math.sin(t * 4.4) * 5.8;
        targetGY = -1.6 + Math.cos(t * 2.8) * 1.3;
      } else if (m === "spawning") {
        const cycle = (t * 1.7) % 1;
        if (cycle < 0.28) {
          const p = cycle / 0.28;
          targetX = W / 2 - p * 5.8;
          targetY = 36.5 + p * 1.5;
          targetSX = 1 - p * 0.09;
          targetSY = 1 + p * 0.09;
          targetTilt = -0.15 * p;
        } else if (cycle < 0.56) {
          const p = (cycle - 0.28) / 0.28;
          targetX = W / 2 - 5.8 + p * 14.5;
          targetY = 32.5 - Math.sin(p * Math.PI) * 3.8;
          targetSX = 1.13;
          targetSY = 0.89;
          targetTilt = 0.17;
        } else {
          const p = (cycle - 0.56) / 0.44;
          targetX = W / 2 + 8.7 * (1 - p);
          targetY = 34.5;
          targetTilt = 0.17 * (1 - p);
        }
        targetGX = 5.5;
        targetGY = -0.5;

        if (now - anim.lastSpawnEmit > 165) {
          anim.lastSpawnEmit = now;
          anim.sparks.push({
            x: anim.x + 18,
            y: anim.y + (Math.random() - 0.5) * 12,
            vx: 2.3 + Math.random() * 1.3,
            vy: (Math.random() - 0.5) * 0.55,
            r: 2 + Math.random() * 1.3,
            life: 1,
          });
        }
      } else if (m === "alert") {
        const hopPhase = (t * 2.25) % 1;
        const hop = hopPhase < 0.45 ? Math.sin((hopPhase / 0.45) * Math.PI) : 0;
        const land =
          hopPhase >= 0.45 && hopPhase < 0.62
            ? Math.sin(((hopPhase - 0.45) / 0.17) * Math.PI)
            : 0;
        targetY = 36.5 - hop * 9.5 + land * 2.2;
        targetSX = 1 - hop * 0.08 + land * 0.12;
        targetSY = 1 + hop * 0.09 - land * 0.11;
        targetTilt = Math.sin(t * 6) * 0.065;
        targetGX = 3.2;
        targetGY = -2.2;
      } else if (m === "success") {
        const joy = Math.abs(Math.sin(t * 4.5));
        targetY = 36.5 - joy * 6.5;
        targetSX = 1 - joy * 0.06 + (1 - joy) * 0.06;
        targetSY = 1 + joy * 0.07 - (1 - joy) * 0.05;
        targetTilt = Math.sin(t * 4.5) * 0.11;
        targetGY = -1;
      } else {
        const breathe = Math.sin(t * 1.55);
        targetY = 41 + breathe * 1.2;
        targetSX = 1.045 + breathe * 0.035;
        targetSY = 0.935 - breathe * 0.035;
        targetTilt = -0.04;
        targetGY = 1.5;
        if (now - anim.lastZEmit > 1150) {
          anim.lastZEmit = now;
          anim.zs.push({ x: W / 2 + 16, y: 24, vy: -0.42, vx: 0.22, life: 1, size: 10 });
        }
      }

      const lerp = 1 - Math.exp(-13 * dt);
      anim.x += (targetX - anim.x) * lerp;
      anim.y += (targetY - anim.y) * lerp;
      const pokeStretch = Math.max(-0.18, Math.min(0.18, -anim.pokeVy * 0.0014));
      anim.scaleX += (targetSX - pokeStretch - anim.scaleX) * lerp;
      anim.scaleY += (targetSY + pokeStretch - anim.scaleY) * lerp;
      anim.tilt += (targetTilt - anim.tilt) * lerp;
      anim.gazeX += (targetGX - anim.gazeX) * lerp;
      anim.gazeY += (targetGY - anim.gazeY) * lerp;

      if (m === "idle" || m === "alert") {
        if (now >= anim.nextBlinkAt) {
          anim.blinkProgress = 1;
          if (!anim.doubleBlink && Math.random() < 0.26) {
            anim.doubleBlink = true;
            anim.nextBlinkAt = now + 225;
          } else {
            anim.doubleBlink = false;
            anim.nextBlinkAt = now + 2500 + Math.random() * 2500;
          }
        }
      }
      if (anim.blinkProgress > 0) {
        anim.blinkProgress = Math.max(0, anim.blinkProgress - dt * 7.5);
      }
      const blinkFactor = 1 - Math.sin(anim.blinkProgress * Math.PI) * 0.92;

      const drawX = anim.x;
      const drawY = anim.y + anim.pokeY;

      ctx.clearRect(0, 0, W, H);

      const orbitColor =
        isDarkTheme && finishId !== "aurora"
          ? "rgba(244, 244, 245, 0.3)"
          : fin.orbit;
      const pearlColor =
        isDarkTheme && finishId !== "aurora"
          ? "#e4e4e7"
          : fin.pearl;

      // 1. Dynamic contact shadow
      const heightAboveFloor = Math.max(0, 46 - drawY);
      const shadowScale = Math.max(0.58, 1 - heightAboveFloor * 0.018);
      const shadowAlpha = Math.max(
        0.05,
        (isDarkTheme ? 0.48 : 0.14) - heightAboveFloor * 0.004,
      );
      ctx.beginPath();
      ctx.ellipse(drawX, 65, 19 * shadowScale * anim.scaleX, 4.2 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fillStyle = isDarkTheme
        ? `rgba(0, 0, 0, ${shadowAlpha})`
        : `rgba(24, 24, 27, ${shadowAlpha})`;
      ctx.fill();

      // 2. Back half of 3D thinking orbit
      const orbitAngle = t * 3.2;
      if (m === "thinking") {
        drawOrbitHalf(drawX, drawY, R + 10, 9.2, -0.22, Math.PI, Math.PI * 2, orbitColor);
        if (Math.sin(orbitAngle) < 0) {
          drawOrbitPearl(drawX, drawY, R + 10, 9.2, -0.22, orbitAngle, pearlColor);
        }
      }

      // 3. Directional launch sparks
      for (let i = anim.sparks.length - 1; i >= 0; i--) {
        const p = anim.sparks[i];
        p.x += p.vx;
        p.y += p.vy;
        p.life -= dt * 1.9;
        if (p.life <= 0) {
          anim.sparks.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2);
        ctx.fillStyle = isDarkTheme
          ? `rgba(244, 244, 245, ${p.life * 0.72})`
          : `rgba(24, 24, 27, ${p.life * 0.65})`;
        ctx.fill();
      }

      // 4. Sculpted Sphere Body (offscreen cached sprite for static finishes)
      ctx.save();
      ctx.translate(drawX, drawY);
      ctx.rotate(anim.tilt);
      ctx.scale(anim.scaleX, anim.scaleY);

      const sprite = getStaticBodySprite(finishId, fin, isDarkTheme, dpr);
      if (sprite) {
        ctx.drawImage(sprite, -SPRITE_SIZE / 2, -SPRITE_SIZE / 2, SPRITE_SIZE, SPRITE_SIZE);
      } else {
        const gxShift = Math.sin(t * 2.2) * 5;
        const gyShift = Math.cos(t * 1.8) * 4;
        const bodyGrad = ctx.createRadialGradient(-7 + gxShift, -9 + gyShift, 2, 0, 0, R + 3);
        bodyGrad.addColorStop(0, fin.top);
        bodyGrad.addColorStop(0.58, fin.mid);
        bodyGrad.addColorStop(1, fin.bot);

        ctx.beginPath();
        ctx.arc(0, 0, R, 0, Math.PI * 2);
        ctx.fillStyle = bodyGrad;
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, R, 0, Math.PI * 2);
        ctx.clip();
        ctx.beginPath();
        ctx.ellipse(
          Math.cos(t * 1.6) * 8,
          9 + Math.sin(t * 2.1) * 4,
          18,
          9,
          -0.3 + Math.sin(t) * 0.2,
          0,
          Math.PI * 2,
        );
        ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
        ctx.fill();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(0, 0, R, 0, Math.PI * 2);
        ctx.fillStyle = auroraBounceGrad;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(0, 0, R, 0, Math.PI * 2);
        ctx.strokeStyle = isDarkTheme ? "rgba(255, 255, 255, 0.16)" : fin.stroke;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.beginPath();
        ctx.ellipse(-7.5, -10.2, 5.4, 2.6, -0.58, 0, Math.PI * 2);
        ctx.fillStyle = fin.rim;
        ctx.fill();
      }

      // 5. Face Features
      const fx = anim.gazeX;
      const fy = anim.gazeY;
      ctx.strokeStyle = fin.eye;
      ctx.fillStyle = fin.eye;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (m === "paused") {
        ctx.lineWidth = 2.1;
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        ctx.arc(-6.6 + fx * 0.4, 1.4 + fy * 0.4, 3.1, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(6.6 + fx * 0.4, 1.4 + fy * 0.4, 3.1, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (m === "success" || anim.pokeSmileTimer > 0) {
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        ctx.arc(-6.4 + fx * 0.3, 1.8, 3.5, 1.12 * Math.PI, 1.88 * Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(6.4 + fx * 0.3, 1.8, 3.5, 1.12 * Math.PI, 1.88 * Math.PI);
        ctx.stroke();
        ctx.fillStyle = fin.cheek;
        ctx.beginPath();
        ctx.ellipse(-11, 4.4, 2.5, 1.35, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(11, 4.4, 2.5, 1.35, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (m === "spawning") {
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        ctx.moveTo(-8.4 + fx * 0.35, -3.4);
        ctx.lineTo(-4 + fx * 0.35, 0.2);
        ctx.lineTo(-8.4 + fx * 0.35, 3.8);
        ctx.moveTo(2.4 + fx * 0.35, -3.4);
        ctx.lineTo(6.8 + fx * 0.35, 0.2);
        ctx.lineTo(2.4 + fx * 0.35, 3.8);
        ctx.stroke();
      } else if (m === "thinking") {
        ctx.beginPath();
        ctx.ellipse(-6.1 + fx, -0.5 + fy, 2.6, 2.6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(6.1 + fx, -0.5 + fy, 2.6, 2.1, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const eh = (m === "alert" ? 5.1 : 4.6) * blinkFactor;
        const ew = m === "alert" ? 2.45 : 2.3;
        ctx.beginPath();
        ctx.ellipse(-6.3 + fx, 0.2 + fy, ew, Math.max(0.8, eh), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(6.3 + fx, 0.2 + fy, ew, Math.max(0.8, eh), 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 6. Front half of 3D orbit
      if (m === "thinking") {
        drawOrbitHalf(drawX, drawY, R + 10, 9.2, -0.22, 0, Math.PI, orbitColor);
        if (Math.sin(orbitAngle) >= 0) {
          drawOrbitPearl(drawX, drawY, R + 10, 9.2, -0.22, orbitAngle, pearlColor);
        }
      }

      // 7. Alert warm amber pulsing badge
      if (m === "alert") {
        const bx = drawX + 18.5;
        const by = drawY - 16.5;
        const ringP = (t * 1.5) % 1;
        ctx.beginPath();
        ctx.arc(bx, by, 4 + ringP * 7, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(217, 119, 6, ${(1 - ringP) * 0.55})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(bx, by, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = "#d97706";
        ctx.fill();
      }

      // 8. Celebration burst particles
      for (let i = anim.burst.length - 1; i >= 0; i--) {
        const b = anim.burst[i];
        b.x += b.vx;
        b.y += b.vy;
        b.vy += 0.04;
        b.life -= dt * 1.45;
        if (b.life <= 0) {
          anim.burst.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = b.life;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r * b.life, 0, Math.PI * 2);
        ctx.fillStyle = b.color;
        ctx.fill();
        ctx.restore();
      }

      // 9. Sleepy drifting 'z'
      for (let i = anim.zs.length - 1; i >= 0; i--) {
        const z = anim.zs[i];
        z.x += z.vx;
        z.y += z.vy;
        z.life -= dt * 0.65;
        if (z.life <= 0) {
          anim.zs.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.font = `500 ${Math.round(z.size + (1 - z.life) * 3)}px sans-serif`;
        ctx.fillStyle = `rgba(113, 113, 122, ${z.life * 0.7})`;
        ctx.fillText("z", z.x, z.y);
        ctx.restore();
      }

      raf = requestAnimationFrame(frame);
    };

    const syncLoop = () => {
      const shouldRun = isInViewport && (typeof document === "undefined" || !document.hidden);
      if (shouldRun && !running) {
        running = true;
        prevNow = performance.now();
        lastDrawNow = 0;
        raf = requestAnimationFrame(frame);
      } else if (!shouldRun && running) {
        running = false;
        cancelAnimationFrame(raf);
      }
    };

    const onVisibility = () => syncLoop();
    document.addEventListener("visibilitychange", onVisibility);

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          isInViewport = entries[0]?.isIntersecting ?? true;
          syncLoop();
        },
        { threshold: 0.01 },
      );
      io.observe(canvas);
    }

    syncLoop();

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      io?.disconnect();
      themeObs?.disconnect();
      resizeObs?.disconnect();
      if (isFinePointer) {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("resize", updateRect);
      }
    };
  }, []);

  return (
    <button
      type="button"
      onClick={() => {
        pokeRef.current();
        onActivate?.();
      }}
      aria-expanded={menuOpen}
      aria-haspopup="menu"
      aria-label={name ? `Acciones de ${name}` : "Acciones del agente"}
      title={
        menuOpen
          ? "Ocultar acciones"
          : `Toca para ver acciones de ${name || "el agente"}`
      }
      className={`bot-canvas-btn${menuOpen ? " is-menu-open" : ""}`}
    >
      <canvas
        ref={canvasRef}
        style={{ width: 112, height: 78, display: "block" }}
      />
    </button>
  );
});

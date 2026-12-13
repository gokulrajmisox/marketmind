"use client";

import React, { useEffect, useRef, useState } from "react";
import { useTheme } from "@/components/ThemeProvider";
import { useMotionSystem } from "@/components/MotionSystem";

/**
 * Lightweight architectural topographic terrain & layered ledger canvas.
 * Renders via native 2D Canvas (zero Three.js / WebGL bundle overhead) and
 * automatically pauses when hidden, off-screen, or under reduced motion.
 */
export function HeroParallaxCanvas() {
  const { theme } = useTheme();
  const { scrollProgressRef, reducedMotion } = useMotionSystem();
  const isDark = theme === "dark";
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerRef = useRef({ x: 0, y: 0, targetX: 0, targetY: 0 });
  const [enableCanvas, setEnableCanvas] = useState(false);

  useEffect(() => {
    const check = () => {
      const isNarrow = window.innerWidth < 640;
      setEnableCanvas(!reducedMotion && !isNarrow);
    };
    check();
    window.addEventListener("resize", check, { passive: true });
    return () => window.removeEventListener("resize", check);
  }, [reducedMotion]);

  useEffect(() => {
    if (!enableCanvas) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let isVisible = true;
    let startTime = performance.now();

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.01 },
    );
    intersectionObserver.observe(container);

    const onMove = (e: PointerEvent) => {
      pointerRef.current.targetX = (e.clientX / window.innerWidth - 0.5) * 2;
      pointerRef.current.targetY = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onMove, { passive: true });

    const gridColor = isDark ? "rgba(63, 72, 62, 0.24)" : "rgba(182, 180, 171, 0.34)";
    const contourBase = isDark ? "rgba(127, 155, 109, 0.22)" : "rgba(119, 122, 114, 0.22)";
    const contourAccent = isDark ? "rgba(168, 201, 135, 0.32)" : "rgba(102, 139, 77, 0.26)";
    const planeFill = isDark ? "rgba(34, 39, 34, 0.72)" : "rgba(255, 255, 255, 0.72)";
    const planeBorder = isDark ? "rgba(74, 83, 72, 0.75)" : "rgba(212, 210, 201, 0.85)";
    const accentFill = isDark ? "rgba(168, 201, 135, 0.22)" : "rgba(168, 201, 135, 0.30)";
    const accentBorder = isDark ? "rgba(168, 201, 135, 0.55)" : "rgba(102, 139, 77, 0.5)";

    const draw = (now: number) => {
      rafId = window.requestAnimationFrame(draw);
      if (!isVisible || document.visibilityState === "hidden") return;

      const t = (now - startTime) * 0.001;
      const scroll = scrollProgressRef.current;

      pointerRef.current.x += (pointerRef.current.targetX - pointerRef.current.x) * 0.06;
      pointerRef.current.y += (pointerRef.current.targetY - pointerRef.current.y) * 0.06;
      const px = pointerRef.current.x;
      const py = pointerRef.current.y;

      ctx.clearRect(0, 0, width, height);

      // 1. Subtle architectural grid with gentle parallax
      const step = 56;
      const offsetX = ((-px * 12) % step + step) % step;
      const offsetY = ((-scroll * 32 - py * 8) % step + step) % step;
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = offsetX; x < width; x += step) {
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, height);
      }
      for (let y = offsetY; y < height; y += step) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(width, y + 0.5);
      }
      ctx.stroke();

      // 2. Topographic contour ribbons along lower terrain
      const lines = 11;
      const baseTop = height * 0.54;
      const verticalSpread = height * 0.44;
      for (let i = 0; i < lines; i++) {
        const ratio = i / (lines - 1);
        const yBase = baseTop + ratio * verticalSpread - scroll * 38;
        ctx.beginPath();
        ctx.strokeStyle = i % 3 === 1 ? contourAccent : contourBase;
        ctx.lineWidth = i % 3 === 1 ? 1.35 : 1;

        const segments = 32;
        for (let s = 0; s <= segments; s++) {
          const u = s / segments;
          const x = u * width;
          const wave1 = Math.sin(u * 5.2 + t * 0.42 + i * 0.48 + px * 0.65) * 16;
          const wave2 = Math.cos(u * 3.1 - t * 0.28 + i * 0.35 + scroll * 2.4) * 10;
          const envelope = Math.sin(u * Math.PI);
          const y = yBase + (wave1 + wave2) * (0.45 + envelope * 0.75) + py * 6 * ratio;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // 3. Layered architectural ledger planes (right side backdrop)
      const planes = [
        {
          x: width * 0.62 + px * 16,
          y: height * 0.16 - scroll * 28 + py * 10,
          w: Math.min(280, width * 0.22),
          h: 152,
          accent: true,
        },
        {
          x: width * 0.71 + px * 24,
          y: height * 0.34 - scroll * 46 + py * 14,
          w: Math.min(240, width * 0.19),
          h: 122,
          accent: false,
        },
        {
          x: width * 0.54 + px * 10,
          y: height * 0.44 - scroll * 20 + py * 6,
          w: Math.min(184, width * 0.15),
          h: 96,
          accent: false,
        },
      ];

      for (const p of planes) {
        ctx.save();
        ctx.fillStyle = p.accent ? accentFill : planeFill;
        ctx.strokeStyle = p.accent ? accentBorder : planeBorder;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(p.x, p.y, p.w, p.h, 8);
        ctx.fill();
        ctx.stroke();

        // Hairline ledger ticks inside card
        ctx.strokeStyle = p.accent ? accentBorder : gridColor;
        ctx.beginPath();
        ctx.moveTo(p.x + 14, p.y + 24);
        ctx.lineTo(p.x + p.w * 0.52, p.y + 24);
        ctx.moveTo(p.x + 14, p.y + p.h - 22);
        ctx.lineTo(p.x + p.w - 14, p.y + p.h - 22);
        ctx.stroke();
        ctx.restore();
      }
    };

    startTime = performance.now();
    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onMove);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
    };
  }, [enableCanvas, isDark, scrollProgressRef]);

  if (!enableCanvas || reducedMotion) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div
          className="absolute inset-0 opacity-45"
          style={{
            backgroundImage:
              "linear-gradient(to right, var(--border-subtle) 1px, transparent 1px), linear-gradient(to bottom, var(--border-subtle) 1px, transparent 1px)",
            backgroundSize: "56px 56px",
          }}
        />
        <div className="hidden sm:block absolute right-[8%] top-[18%] h-48 w-72 rounded-lg border bg-[var(--bg-surface)]/80 shadow-sm" />
        <div className="hidden sm:block absolute right-[14%] top-[34%] h-36 w-60 rounded-lg border border-[#668B4D]/40 bg-[#A8C987]/25" />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <canvas ref={canvasRef} className="h-full w-full block" />
    </div>
  );
}

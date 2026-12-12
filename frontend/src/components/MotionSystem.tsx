"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Link, { type LinkProps } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger);

interface MotionSystemContextValue {
  scrollProgressRef: React.MutableRefObject<number>;
  navigate: (href: string) => void;
  reducedMotion: boolean;
}

const MotionSystemContext = createContext<MotionSystemContextValue>({
  scrollProgressRef: { current: 0 },
  navigate: () => {},
  reducedMotion: false,
});

export function useMotionSystem() {
  return useContext(MotionSystemContext);
}

export function MotionSystemProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const scrollProgressRef = useRef(0);
  const lenisRef = useRef<Lenis | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const veilRef = useRef<HTMLDivElement | null>(null);
  const prevPathRef = useRef(pathname);
  const safetyTimerRef = useRef<number | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  // Single global Lenis instance synchronized with GSAP ticker + ScrollTrigger
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePref = () => setReducedMotion(mq.matches);
    updatePref();
    mq.addEventListener("change", updatePref);

    if (mq.matches) {
      return () => mq.removeEventListener("change", updatePref);
    }

    ScrollTrigger.config({ ignoreMobileResize: true });
    const lenis = new Lenis({
      autoRaf: false,
      duration: 1.05,
      smoothWheel: true,
      touchMultiplier: 1,
    });
    lenisRef.current = lenis;

    lenis.on("scroll", (e) => {
      scrollProgressRef.current = Number.isFinite(e.progress) ? e.progress : 0;
      ScrollTrigger.update();
    });

    const onTick = (time: number) => {
      lenis.raf(time * 1000);
    };
    gsap.ticker.add(onTick);
    gsap.ticker.lagSmoothing(0);

    return () => {
      mq.removeEventListener("change", updatePref);
      gsap.ticker.remove(onTick);
      lenis.destroy();
      lenisRef.current = null;
      ScrollTrigger.getAll().forEach((st) => st.kill());
    };
  }, []);

  const hideVeilImmediate = useCallback(() => {
    const veil = veilRef.current;
    if (!veil) return;
    gsap.killTweensOf(veil);
    gsap.set(veil, { scaleY: 0, autoAlpha: 0, transformOrigin: "top center" });
  }, []);

  // Coordinated incoming route transition + scroll restoration
  useEffect(() => {
    if (prevPathRef.current === pathname) return;
    const fromLanding = prevPathRef.current === "/" && pathname !== "/";
    prevPathRef.current = pathname;

    if (safetyTimerRef.current !== null) {
      window.clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }

    if (lenisRef.current) {
      lenisRef.current.scrollTo(0, { immediate: true });
    } else {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
    scrollProgressRef.current = 0;

    requestAnimationFrame(() => {
      ScrollTrigger.refresh();
    });

    const stage = stageRef.current;
    const veil = veilRef.current;
    if (reducedMotion || !stage) {
      hideVeilImmediate();
      return;
    }

    const ctx = gsap.context(() => {
      if (veil) {
        if (fromLanding) {
          gsap.fromTo(
            veil,
            { scaleY: 1, autoAlpha: 1, transformOrigin: "top center" },
            {
              scaleY: 0,
              autoAlpha: 0,
              duration: 0.36,
              ease: "power3.inOut",
            },
          );
        } else {
          hideVeilImmediate();
        }
      }

      gsap.fromTo(
        stage,
        { opacity: fromLanding ? 0.85 : 0.92, y: fromLanding ? 14 : 8 },
        {
          opacity: 1,
          y: 0,
          duration: fromLanding ? 0.38 : 0.26,
          ease: "power3.out",
          clearProps: "transform",
        },
      );
    });

    return () => {
      ctx.revert();
      hideVeilImmediate();
    };
  }, [pathname, reducedMotion, hideVeilImmediate]);

  const navigate = useCallback(
    (href: string) => {
      if (!href || href === pathname) return;

      if (href.startsWith("#")) {
        const target = document.querySelector(href);
        if (target && lenisRef.current && !reducedMotion) {
          lenisRef.current.scrollTo(target as HTMLElement, { offset: -64 });
        } else {
          target?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth" });
        }
        return;
      }

      if (reducedMotion) {
        router.push(href);
        return;
      }

      const enteringWorkspace = pathname === "/" && href !== "/";
      const veil = veilRef.current;

      if (enteringWorkspace && veil) {
        gsap.killTweensOf(veil);
        if (safetyTimerRef.current !== null) {
          window.clearTimeout(safetyTimerRef.current);
        }
        // Fail-safe guarantee so veil can never remain stuck after navigation
        safetyTimerRef.current = window.setTimeout(() => {
          hideVeilImmediate();
        }, 1200);

        gsap.fromTo(
          veil,
          { scaleY: 0, autoAlpha: 1, transformOrigin: "bottom center" },
          {
            scaleY: 1,
            autoAlpha: 1,
            duration: 0.24,
            ease: "power3.inOut",
            onComplete: () => {
              router.push(href);
            },
          },
        );
      } else {
        router.push(href);
      }
    },
    [pathname, reducedMotion, router, hideVeilImmediate],
  );

  return (
    <MotionSystemContext.Provider value={{ scrollProgressRef, navigate, reducedMotion }}>
      <div
        ref={veilRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-50 invisible opacity-0 scale-y-0 bg-[#171A18] dark:bg-[#222722]"
      />
      <div ref={stageRef} className="min-h-screen">
        {children}
      </div>
    </MotionSystemContext.Provider>
  );
}

export function TransitionLink({
  href,
  onClick,
  children,
  ...rest
}: LinkProps &
  Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, keyof LinkProps> & {
    children: React.ReactNode;
  }) {
  const { navigate } = useMotionSystem();

  return (
    <Link
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (
          e.defaultPrevented ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey ||
          e.button !== 0
        ) {
          return;
        }
        const targetHref = typeof href === "string" ? href : href.pathname ?? "";
        if (!targetHref || targetHref.startsWith("http")) return;
        e.preventDefault();
        navigate(targetHref);
      }}
      {...rest}
    >
      {children}
    </Link>
  );
}

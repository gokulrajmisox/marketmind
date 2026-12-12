"use client";

import React, { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { useMotionSystem } from "./MotionSystem";

export function AnimatedNumber({
  value,
  format,
  className,
}: {
  value: number;
  format?: (val: number) => string;
  className?: string;
}) {
  const { reducedMotion } = useMotionSystem();
  const [display, setDisplay] = useState(value);
  const trackerRef = useRef({ val: value });

  useEffect(() => {
    if (reducedMotion) {
      trackerRef.current.val = value;
      setDisplay(value);
      return;
    }

    const tween = gsap.to(trackerRef.current, {
      val: value,
      duration: 0.45,
      ease: "power2.out",
      onUpdate: () => setDisplay(trackerRef.current.val),
    });

    return () => {
      tween.kill();
    };
  }, [value, reducedMotion]);

  const text = format ? format(display) : Math.round(display).toLocaleString("en-US");
  return <span className={className}>{text}</span>;
}

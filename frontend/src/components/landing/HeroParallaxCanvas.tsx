"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { useTheme } from "@/components/ThemeProvider";
import { useMotionSystem } from "@/components/MotionSystem";

interface SceneProps {
  scrollRef: React.MutableRefObject<number>;
  pointerRef: React.MutableRefObject<{ x: number; y: number }>;
  isDark: boolean;
}

const VERTEX_SHADER = `
  uniform float uTime;
  uniform float uScroll;
  uniform vec2 uPointer;
  varying vec2 vUv;
  varying float vElevation;

  void main() {
    vUv = uv;
    vec3 pos = position;
    float wave1 = sin(pos.x * 0.75 + uTime * 0.35 + uScroll * 2.2) * 0.22;
    float wave2 = cos(pos.y * 0.9 - uTime * 0.25 + uPointer.x * 0.6) * 0.16;
    float ridge = sin((pos.x + pos.y) * 0.45 + uScroll * 1.4) * 0.12;
    pos.z += wave1 + wave2 + ridge;
    vElevation = pos.z;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  uniform vec3 uBaseColor;
  uniform vec3 uLineColor;
  uniform vec3 uAccentColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying float vElevation;

  void main() {
    float contour = abs(fract(vElevation * 9.0 - 0.5) - 0.5) / fwidth(vElevation * 9.0);
    float line = 1.0 - min(contour, 1.0);
    float radialFade = 1.0 - smoothstep(0.28, 0.72, distance(vUv, vec2(0.5)));
    vec3 col = mix(uBaseColor, uLineColor, line * 0.55);
    col = mix(col, uAccentColor, smoothstep(0.18, 0.45, vElevation) * 0.45);
    gl_FragColor = vec4(col, radialFade * (0.28 + line * 0.42) * uOpacity);
  }
`;

function AllocationTerrain({ scrollRef, pointerRef, isDark }: SceneProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uScroll: { value: 0 },
      uPointer: { value: new THREE.Vector2(0, 0) },
      uBaseColor: { value: new THREE.Color(isDark ? "#1B201C" : "#ECEBE5") },
      uLineColor: { value: new THREE.Color(isDark ? "#668B4D" : "#777A72") },
      uAccentColor: { value: new THREE.Color("#A8C987") },
      uOpacity: { value: 1.0 },
    }),
    [],
  );

  useEffect(() => {
    uniforms.uBaseColor.value.set(isDark ? "#1B201C" : "#ECEBE5");
    uniforms.uLineColor.value.set(isDark ? "#7F9B6D" : "#777A72");
  }, [isDark, uniforms]);

  useFrame((state, delta) => {
    uniforms.uTime.value += delta;
    uniforms.uScroll.value = THREE.MathUtils.damp(
      uniforms.uScroll.value,
      scrollRef.current,
      4,
      delta,
    );
    uniforms.uPointer.value.x = THREE.MathUtils.damp(
      uniforms.uPointer.value.x,
      pointerRef.current.x,
      5,
      delta,
    );
    uniforms.uPointer.value.y = THREE.MathUtils.damp(
      uniforms.uPointer.value.y,
      pointerRef.current.y,
      5,
      delta,
    );
    if (meshRef.current) {
      meshRef.current.rotation.z = THREE.MathUtils.damp(
        meshRef.current.rotation.z,
        pointerRef.current.x * 0.04,
        4,
        delta,
      );
    }
    state.camera.position.x = THREE.MathUtils.damp(
      state.camera.position.x,
      pointerRef.current.x * 0.65,
      4,
      delta,
    );
    state.camera.position.y = THREE.MathUtils.damp(
      state.camera.position.y,
      1.65 - scrollRef.current * 0.8 + pointerRef.current.y * 0.35,
      4,
      delta,
    );
    state.camera.lookAt(0, 0, 0);
  });

  return (
    <mesh ref={meshRef} rotation={[-Math.PI / 2.25, 0, 0]} position={[0, -0.95, -1.2]}>
      <planeGeometry args={[14, 10, 84, 64]} />
      <shaderMaterial
        vertexShader={VERTEX_SHADER}
        fragmentShader={FRAGMENT_SHADER}
        uniforms={uniforms}
        transparent
        depthWrite={false}
      />
    </mesh>
  );
}

function SpatialPlaneCard({
  pos,
  size,
  accent,
  panelColor,
  frameColor,
}: {
  pos: [number, number, number];
  size: [number, number, number];
  accent: boolean;
  panelColor: string;
  frameColor: string;
}) {
  const edgesGeo = useMemo(() => {
    const box = new THREE.BoxGeometry(...size);
    const edges = new THREE.EdgesGeometry(box);
    box.dispose();
    return edges;
  }, [size]);

  useEffect(() => {
    return () => edgesGeo.dispose();
  }, [edgesGeo]);

  return (
    <group position={pos}>
      <mesh>
        <boxGeometry args={size} />
        <meshStandardMaterial
          color={accent ? "#A8C987" : panelColor}
          roughness={0.45}
          metalness={0.08}
          transparent
          opacity={accent ? 0.88 : 0.92}
        />
      </mesh>
      <lineSegments geometry={edgesGeo}>
        <lineBasicMaterial color={accent ? "#668B4D" : frameColor} />
      </lineSegments>
    </group>
  );
}

function SpatialAllocationLayers({ scrollRef, pointerRef, isDark }: SceneProps) {
  const backRef = useRef<THREE.Group>(null);
  const midRef = useRef<THREE.Group>(null);
  const foreRef = useRef<THREE.Group>(null);

  const cards = useMemo(
    () => [
      { pos: [2.4, 0.75, -1.4] as [number, number, number], size: [1.9, 1.15, 0.05] as [number, number, number], accent: true },
      { pos: [3.3, -0.35, -0.3] as [number, number, number], size: [1.55, 0.92, 0.05] as [number, number, number], accent: false },
      { pos: [1.45, -0.55, 0.65] as [number, number, number], size: [1.35, 0.78, 0.04] as [number, number, number], accent: false },
      { pos: [-2.9, 0.9, -2.2] as [number, number, number], size: [1.8, 1.05, 0.04] as [number, number, number], accent: false },
    ],
    [],
  );

  useFrame((_, delta) => {
    const s = scrollRef.current;
    const px = pointerRef.current.x;
    const py = pointerRef.current.y;

    if (backRef.current) {
      backRef.current.position.x = THREE.MathUtils.damp(backRef.current.position.x, -px * 0.25, 4, delta);
      backRef.current.position.y = THREE.MathUtils.damp(backRef.current.position.y, s * 0.7, 4, delta);
    }
    if (midRef.current) {
      midRef.current.position.x = THREE.MathUtils.damp(midRef.current.position.x, px * 0.5, 4, delta);
      midRef.current.position.y = THREE.MathUtils.damp(midRef.current.position.y, s * 1.35 + py * 0.25, 4, delta);
      midRef.current.rotation.y = THREE.MathUtils.damp(midRef.current.rotation.y, -0.22 + px * 0.08, 4, delta);
    }
    if (foreRef.current) {
      foreRef.current.position.x = THREE.MathUtils.damp(foreRef.current.position.x, px * 0.85, 5, delta);
      foreRef.current.position.y = THREE.MathUtils.damp(foreRef.current.position.y, s * 2.1 + py * 0.4, 5, delta);
    }
  });

  const panelColor = isDark ? "#222722" : "#FFFFFF";
  const frameColor = isDark ? "#434A42" : "#D4D2C9";

  return (
    <>
      {/* Background architectural grid */}
      <group ref={backRef} position={[0, -0.4, -3.5]}>
        <gridHelper
          args={[18, 24, isDark ? "#333933" : "#D8D6CD", isDark ? "#262B26" : "#E5E3DB"]}
          rotation={[Math.PI / 2, 0, 0]}
        />
      </group>

      {/* Midground spatial allocation planes */}
      <group ref={midRef} rotation={[0.08, -0.22, 0]}>
        {cards.map((c, idx) => (
          <SpatialPlaneCard
            key={idx}
            pos={c.pos}
            size={c.size}
            accent={c.accent}
            panelColor={panelColor}
            frameColor={frameColor}
          />
        ))}
      </group>

      {/* Foreground allocation nodes */}
      <group ref={foreRef}>
        <mesh position={[1.9, 0.35, 1.3]}>
          <octahedronGeometry args={[0.14, 0]} />
          <meshStandardMaterial color="#668B4D" roughness={0.3} metalness={0.25} />
        </mesh>
        <mesh position={[2.8, -0.15, 1.1]}>
          <boxGeometry args={[0.16, 0.16, 0.16]} />
          <meshStandardMaterial color="#A8C987" roughness={0.35} metalness={0.2} />
        </mesh>
      </group>
    </>
  );
}

function checkWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext("webgl2") || canvas.getContext("webgl")),
    );
  } catch {
    return false;
  }
}

export function HeroParallaxCanvas() {
  const { theme } = useTheme();
  const { scrollProgressRef, reducedMotion } = useMotionSystem();
  const isDark = theme === "dark";
  const pointerRef = useRef({ x: 0, y: 0 });
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    const isLowPower =
      typeof navigator !== "undefined" &&
      navigator.hardwareConcurrency !== undefined &&
      navigator.hardwareConcurrency <= 2;
    const isNarrowMobile = typeof window !== "undefined" && window.innerWidth < 640;
    setSupported(!reducedMotion && !isLowPower && !isNarrowMobile && checkWebGL());

    const onMove = (e: PointerEvent) => {
      if (reducedMotion) return;
      pointerRef.current.x = (e.clientX / window.innerWidth - 0.5) * 2;
      pointerRef.current.y = -(e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [reducedMotion]);

  // CSS architectural fallback when WebGL is unavailable, mobile narrow viewport, or reduced-motion is enabled
  if (!supported || reducedMotion) {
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
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <Canvas
        dpr={[1, 1.75]}
        camera={{ position: [0, 1.65, 6.2], fov: 42 }}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      >
        <ambientLight intensity={isDark ? 0.7 : 0.9} />
        <directionalLight position={[4, 6, 5]} intensity={isDark ? 1.1 : 1.35} />
        <directionalLight position={[-4, 2, -2]} intensity={0.4} color="#A8C987" />
        <AllocationTerrain scrollRef={scrollProgressRef} pointerRef={pointerRef} isDark={isDark} />
        <SpatialAllocationLayers scrollRef={scrollProgressRef} pointerRef={pointerRef} isDark={isDark} />
      </Canvas>
    </div>
  );
}

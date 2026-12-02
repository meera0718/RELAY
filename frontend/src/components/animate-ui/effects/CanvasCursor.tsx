"use client";

import { useEffect, useRef } from "react";

export interface CanvasCursorProps {
  /** Number of overlapping fluid trails. */
  trails?: number;
  /** Number of connected physics nodes per trail. */
  nodesPerTrail?: number;
  /** Velocity friction applied to every node update. */
  friction?: number;
  /** Velocity coupling inherited from the preceding node. */
  dampening?: number;
  /** Spring attenuation down the node chain. */
  tension?: number;
  /** Base spring stiffness before per-trail variation. */
  spring?: number;
  /** Current UI theme so trail blend mode and lightness remain balanced. */
  theme?: "dark" | "light";
  /** Optional wrapper classes for the fixed canvas layer. */
  className?: string;
}

interface CursorNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface TrailLine {
  spring: number;
  friction: number;
  nodes: CursorNode[];
}

interface HueOscillator {
  phase: number;
  offset: number;
  frequency: number;
  amplitude: number;
}

interface CursorSimulationState {
  width: number;
  height: number;
  dpr: number;
  targetX: number;
  targetY: number;
  hasPointer: boolean;
  running: boolean;
  rafId: number | null;
  oscillator: HueOscillator;
  lines: TrailLine[];
}

function createTrailLine(
  index: number,
  totalTrails: number,
  nodesPerTrail: number,
  baseSpring: number,
  baseFriction: number,
  startX: number,
  startY: number,
): TrailLine {
  const spreadRatio = totalTrails > 1 ? index / (totalTrails - 1) : 0;
  const springVariation = (spreadRatio - 0.5) * 0.045;
  const frictionVariation = ((index % 5) - 2) * 0.003;

  const nodes: CursorNode[] = Array.from({ length: nodesPerTrail }, () => ({
    x: startX,
    y: startY,
    vx: 0,
    vy: 0,
  }));

  return {
    spring: baseSpring + springVariation,
    friction: baseFriction + frictionVariation,
    nodes,
  };
}

function stepOscillator(oscillator: HueOscillator): number {
  oscillator.phase += oscillator.frequency;
  const rawHue =
    oscillator.offset + Math.sin(oscillator.phase) * oscillator.amplitude;
  return ((rawHue % 360) + 360) % 360;
}

function updateTrailLine(
  line: TrailLine,
  targetX: number,
  targetY: number,
  dampening: number,
  tension: number,
): number {
  let springStrength = line.spring;
  const head = line.nodes[0];
  head.vx += (targetX - head.x) * springStrength;
  head.vy += (targetY - head.y) * springStrength;

  let energy = 0;

  for (let i = 0; i < line.nodes.length; i += 1) {
    const node = line.nodes[i];
    if (i > 0) {
      const prev = line.nodes[i - 1];
      node.vx += (prev.x - node.x) * springStrength;
      node.vy += (prev.y - node.y) * springStrength;
      node.vx += prev.vx * dampening;
      node.vy += prev.vy * dampening;
    }

    node.vx *= line.friction;
    node.vy *= line.friction;
    node.x += node.vx;
    node.y += node.vy;

    const dx = Math.abs(targetX - node.x);
    const dy = Math.abs(targetY - node.y);
    const speed = Math.abs(node.vx) + Math.abs(node.vy);
    const nodeEnergy = dx + dy + speed;
    if (nodeEnergy > energy) {
      energy = nodeEnergy;
    }

    springStrength *= tension;
  }

  return energy;
}

function drawTrailLine(ctx: CanvasRenderingContext2D, line: TrailLine): void {
  const { nodes } = line;
  if (nodes.length < 3) {
    return;
  }

  ctx.beginPath();
  ctx.moveTo(nodes[0].x, nodes[0].y);

  for (let i = 1; i < nodes.length - 2; i += 1) {
    const current = nodes[i];
    const next = nodes[i + 1];
    const midX = 0.5 * (current.x + next.x);
    const midY = 0.5 * (current.y + next.y);
    ctx.quadraticCurveTo(current.x, current.y, midX, midY);
  }

  const secondLast = nodes[nodes.length - 2];
  const last = nodes[nodes.length - 1];
  ctx.quadraticCurveTo(secondLast.x, secondLast.y, last.x, last.y);
  ctx.stroke();
}

export function CanvasCursor({
  trails = 20,
  nodesPerTrail = 50,
  friction = 0.5,
  dampening = 0.25,
  tension = 0.98,
  spring = 0.4,
  theme = "dark",
  className = "",
}: CanvasCursorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const themeRef = useRef<"dark" | "light">(theme);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") {
      return;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    const reducedMotionQuery = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    );
    const touchOnlyQuery = window.matchMedia(
      "(hover: none) and (pointer: coarse)",
    );

    const simulation: CursorSimulationState = {
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
      targetX: window.innerWidth * 0.5,
      targetY: window.innerHeight * 0.5,
      hasPointer: false,
      running: false,
      rafId: null,
      oscillator: {
        phase: 0,
        offset: 285,
        frequency: 0.0015,
        amplitude: 85,
      },
      lines: [],
    };

    const syncCanvasSize = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      simulation.width = width;
      simulation.height = height;
      simulation.dpr = dpr;

      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const initLines = (startX: number, startY: number) => {
      simulation.lines = Array.from({ length: trails }, (_, index) =>
        createTrailLine(
          index,
          trails,
          nodesPerTrail,
          spring,
          friction,
          startX,
          startY,
        ),
      );
    };

    const clearCanvas = () => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    };

    const stopLoop = () => {
      simulation.running = false;
      if (simulation.rafId !== null) {
        window.cancelAnimationFrame(simulation.rafId);
        simulation.rafId = null;
      }
    };

    const isAnimationAllowed = () =>
      !reducedMotionQuery.matches &&
      !touchOnlyQuery.matches &&
      !document.hidden;

    const renderFrame = () => {
      if (!simulation.running || !isAnimationAllowed()) {
        stopLoop();
        clearCanvas();
        return;
      }

      clearCanvas();

      let maxEnergy = 0;
      for (let i = 0; i < simulation.lines.length; i += 1) {
        const lineEnergy = updateTrailLine(
          simulation.lines[i],
          simulation.targetX,
          simulation.targetY,
          dampening,
          tension,
        );
        if (lineEnergy > maxEnergy) {
          maxEnergy = lineEnergy;
        }
      }

      // Gently fade trail opacity as nodes converge onto the resting cursor.
      const energyAlphaFactor = Math.min(1, maxEnergy / 18);
      if (maxEnergy < 0.08) {
        stopLoop();
        clearCanvas();
        return;
      }

      const hue = Math.round(stepOscillator(simulation.oscillator));
      const isDark = themeRef.current === "dark";
      const baseAlpha = isDark ? 0.24 : 0.2;
      const strokeAlpha = (baseAlpha * energyAlphaFactor).toFixed(3);

      ctx.save();
      ctx.globalCompositeOperation = isDark ? "lighter" : "source-over";
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = isDark ? 1 : 1.15;
      ctx.strokeStyle = isDark
        ? `hsla(${hue}, 88%, 66%, ${strokeAlpha})`
        : `hsla(${hue}, 78%, 46%, ${strokeAlpha})`;

      for (let i = 0; i < simulation.lines.length; i += 1) {
        drawTrailLine(ctx, simulation.lines[i]);
      }
      ctx.restore();

      simulation.rafId = window.requestAnimationFrame(renderFrame);
    };

    const startLoop = () => {
      if (simulation.running || !isAnimationAllowed() || !simulation.hasPointer) {
        return;
      }
      simulation.running = true;
      simulation.rafId = window.requestAnimationFrame(renderFrame);
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !isAnimationAllowed()) {
        return;
      }

      const nextX = event.clientX;
      const nextY = event.clientY;
      simulation.targetX = nextX;
      simulation.targetY = nextY;

      if (!simulation.hasPointer) {
        simulation.hasPointer = true;
        initLines(nextX, nextY);
      }

      startLoop();
    };

    const handleResize = () => {
      syncCanvasSize();
      if (!isAnimationAllowed()) {
        stopLoop();
        clearCanvas();
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else if (simulation.hasPointer && isAnimationAllowed()) {
        startLoop();
      }
    };

    const handleMotionOrPointerChange = () => {
      if (!isAnimationAllowed()) {
        stopLoop();
        clearCanvas();
      } else if (simulation.hasPointer) {
        startLoop();
      }
    };

    syncCanvasSize();

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("resize", handleResize);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    reducedMotionQuery.addEventListener("change", handleMotionOrPointerChange);
    touchOnlyQuery.addEventListener("change", handleMotionOrPointerChange);

    return () => {
      stopLoop();
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      reducedMotionQuery.removeEventListener(
        "change",
        handleMotionOrPointerChange,
      );
      touchOnlyQuery.removeEventListener(
        "change",
        handleMotionOrPointerChange,
      );
      clearCanvas();
    };
  }, [trails, nodesPerTrail, friction, dampening, tension, spring]);

  return (
    <canvas
      ref={canvasRef}
      data-slot="canvas-cursor"
      aria-hidden="true"
      className={`pointer-events-none fixed inset-0 z-[5] block ${className}`.trim()}
    />
  );
}

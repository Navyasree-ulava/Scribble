import rough from "roughjs";
import type { RoughCanvas } from "roughjs/bin/canvas";
import type { Drawable, Options } from "roughjs/bin/core";
import { LINE_HEIGHT, boundsOf, fontSizeOf } from "./geometry";
import { DEFAULT_STYLE, type LineShape, type PencilShape, type Shape } from "./types";

const generator = rough.generator();

export function createRoughCanvas(canvas: HTMLCanvasElement): RoughCanvas {
    return rough.canvas(canvas);
}

export type DrawMode = "normal" | "ghost" | "dim";

// Shapes are immutable (every edit makes a new object), so a WeakMap keyed by
// the shape is a perfect cache: a new object is a cache miss, and old entries
// are collected with the shapes themselves.
const drawableCache = new WeakMap<Shape, Drawable[]>();
const ghostCache = new WeakMap<Shape, Drawable[]>();
const pathCache = new WeakMap<Shape, Path2D>();

function hashSeed(shape: Shape): number {
    if (shape.seed !== undefined) return shape.seed;
    // Shapes saved before styling existed have no seed. Derive a stable one
    // from the geometry so they do not wobble differently on every render.
    const b = boundsOf(shape);
    return (Math.abs(Math.round(b.x * 7 + b.y * 13 + b.width * 17 + b.height * 31)) % 2_147_483_646) + 1;
}

function roughOptions(shape: Shape, ghost: boolean): Options {
    const stroke = shape.stroke ?? DEFAULT_STYLE.stroke;
    const strokeWidth = shape.strokeWidth ?? DEFAULT_STYLE.strokeWidth;
    const roughness = shape.roughness ?? DEFAULT_STYLE.roughness;
    const fill = shape.fill ?? DEFAULT_STYLE.fill;
    return {
        seed: hashSeed(shape),
        stroke: ghost ? "#a855f7" : stroke,
        strokeWidth,
        roughness,
        bowing: roughness === 0 ? 0 : 1,
        fill: fill === "transparent" ? undefined : fill,
        fillStyle: "hachure",
        fillWeight: Math.max(1, strokeWidth / 2),
        hachureGap: Math.max(6, strokeWidth * 4),
        disableMultiStroke: roughness === 0,
        strokeLineDash: ghost ? [8, 6] : undefined,
    };
}

function arrowHead(shape: LineShape, opts: Options): Drawable[] {
    const angle = Math.atan2(shape.y2 - shape.y1, shape.x2 - shape.x1);
    const length = Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1);
    const sw = shape.strokeWidth ?? DEFAULT_STYLE.strokeWidth;
    const size = Math.min(length * 0.5, 12 + sw * 3);
    const wing = (delta: number) =>
        generator.line(
            shape.x2, shape.y2,
            shape.x2 - size * Math.cos(angle + delta), shape.y2 - size * Math.sin(angle + delta),
            { ...opts, fill: undefined },
        );
    return [wing(Math.PI / 6), wing(-Math.PI / 6)];
}

function buildDrawables(shape: Shape, ghost: boolean): Drawable[] {
    const opts = roughOptions(shape, ghost);
    switch (shape.type) {
        case "rect": {
            const b = boundsOf(shape);
            return [generator.rectangle(b.x, b.y, b.width, b.height, opts)];
        }
        case "diamond": {
            const b = boundsOf(shape);
            return [generator.polygon([
                [b.x + b.width / 2, b.y], [b.x + b.width, b.y + b.height / 2],
                [b.x + b.width / 2, b.y + b.height], [b.x, b.y + b.height / 2],
            ], opts)];
        }
        case "ellipse":
        case "circle": {
            const b = boundsOf(shape);
            return [generator.ellipse(b.x + b.width / 2, b.y + b.height / 2, b.width, b.height, opts)];
        }
        case "line":
            return [generator.line(shape.x1, shape.y1, shape.x2, shape.y2, { ...opts, fill: undefined })];
        case "arrow":
            return [
                generator.line(shape.x1, shape.y1, shape.x2, shape.y2, { ...opts, fill: undefined }),
                ...arrowHead(shape, opts),
            ];
        default:
            return [];
    }
}

/** Smooth freehand path through the points using midpoint quadratic curves. */
function buildPath(shape: PencilShape): Path2D {
    const path = new Path2D();
    const pts = shape.points;
    if (pts.length === 0) return path;
    path.moveTo(pts[0]!.x, pts[0]!.y);
    if (pts.length === 1) {
        path.lineTo(pts[0]!.x + 0.01, pts[0]!.y);
        return path;
    }
    for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i]!.x + pts[i + 1]!.x) / 2;
        const my = (pts[i]!.y + pts[i + 1]!.y) / 2;
        path.quadraticCurveTo(pts[i]!.x, pts[i]!.y, mx, my);
    }
    const last = pts[pts.length - 1]!;
    path.lineTo(last.x, last.y);
    return path;
}

export function fontFamily(): string {
    if (typeof document === "undefined") return "cursive";
    const v = getComputedStyle(document.documentElement).getPropertyValue("--font-hand").trim();
    return v ? `${v}, cursive` : "cursive";
}

export function drawShape(ctx: CanvasRenderingContext2D, rc: RoughCanvas, shape: Shape, mode: DrawMode = "normal") {
    const ghost = mode === "ghost";
    ctx.save();
    if (mode === "dim") ctx.globalAlpha = 0.25;
    if (ghost) ctx.globalAlpha = 0.9;

    if (shape.type === "pencil") {
        let path = pathCache.get(shape);
        if (!path) pathCache.set(shape, (path = buildPath(shape)));
        ctx.strokeStyle = ghost ? "#a855f7" : shape.stroke ?? DEFAULT_STYLE.stroke;
        ctx.lineWidth = shape.strokeWidth ?? DEFAULT_STYLE.strokeWidth;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        if (ghost) ctx.setLineDash([8, 6]);
        ctx.stroke(path);
    } else if (shape.type === "text") {
        const fontSize = fontSizeOf(shape);
        ctx.font = `${fontSize}px ${fontFamily()}`;
        ctx.fillStyle = ghost ? "#a855f7" : shape.stroke ?? DEFAULT_STYLE.stroke;
        ctx.textAlign = shape.align === "center" ? "center" : "left";
        ctx.textBaseline = "alphabetic";
        shape.text.split("\n").forEach((line, i) => {
            ctx.fillText(line, shape.x, shape.y + i * fontSize * LINE_HEIGHT);
        });
    } else {
        const cache = ghost ? ghostCache : drawableCache;
        let drawables = cache.get(shape);
        if (!drawables) cache.set(shape, (drawables = buildDrawables(shape, ghost)));
        for (const d of drawables) rc.draw(d);
    }
    ctx.restore();
}

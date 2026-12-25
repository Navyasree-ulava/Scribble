/**
 * Pure (network-free) logic behind Scribble's AI features: turning the board
 * into a prompt, and turning model output back into validated canvas shapes.
 *
 * Keeping this separate from the model calls means the part that decides
 * what is allowed to reach the canvas can be unit tested without an API key.
 */
import { z } from "zod";
import { ShapeSchema, parseShapeMessage, type ShapeData, type StoredShape } from "@repo/common/types";

/** The visible part of the board, in board coordinates (x, y is its top-left corner). */
export type Viewport = { x?: number; y?: number; width: number; height: number };

// ---------------------------------------------------------------------------
// Board -> prompt
// ---------------------------------------------------------------------------

/** How many points of a pencil stroke are shown to the model. */
const STROKE_SAMPLE_POINTS = 12;

export function rowsToShapes(rows: { id: number; message: string }[]): StoredShape[] {
    const shapes: StoredShape[] = [];
    for (const row of rows) {
        const shape = parseShapeMessage(row.message);
        if (shape) shapes.push({ ...shape, id: row.id });
    }
    return shapes;
}

function round(n: number) {
    return Math.round(n);
}

function sampleStroke(points: { x: number; y: number }[]) {
    if (points.length <= STROKE_SAMPLE_POINTS) return points;
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < STROKE_SAMPLE_POINTS; i++) {
        out.push(points[Math.round((i * (points.length - 1)) / (STROKE_SAMPLE_POINTS - 1))]!);
    }
    return out;
}

/**
 * Compact one-line-per-shape description of the board. Strokes are sampled
 * rather than dumped in full: a long freehand stroke can be thousands of
 * points, which would cost tokens without helping the model.
 */
export function describeShapes(shapes: StoredShape[], maxShapes = 150): string {
    if (shapes.length === 0) return "(the canvas is empty)";
    const shown = shapes.slice(-maxShapes);
    const lines = shown.map((s) => {
        switch (s.type) {
            case "rect":
            case "diamond":
            case "ellipse":
                return `#${s.id} ${s.type} x=${round(s.x)} y=${round(s.y)} w=${round(s.width)} h=${round(s.height)}`;
            case "circle":
                return `#${s.id} ellipse x=${round(s.centerX - Math.abs(s.radius))} y=${round(s.centerY - Math.abs(s.radius))} w=${round(Math.abs(s.radius) * 2)} h=${round(Math.abs(s.radius) * 2)}`;
            case "text":
                return `#${s.id} text ${s.align === "center" ? "centre" : "left"}=(${round(s.x)},${round(s.y)}) "${s.text.replace(/\s+/g, " ")}"`;
            case "line":
            case "arrow":
                return `#${s.id} ${s.type} from (${round(s.x1)},${round(s.y1)}) to (${round(s.x2)},${round(s.y2)})`;
            case "pencil": {
                const pts = sampleStroke(s.points).map((p) => `(${round(p.x)},${round(p.y)})`);
                return `#${s.id} pencil ${pts.join(" ")}`;
            }
        }
    });
    const omitted = shapes.length - shown.length;
    return (omitted > 0 ? `(${omitted} older shapes omitted)\n` : "") + lines.join("\n");
}

// ---------------------------------------------------------------------------
// Model output schemas
//
// These are deliberately flat (one object type, every field required) rather
// than reusing the discriminated ShapeSchema: structured outputs handle plain
// objects most reliably, and a layout-oriented vocabulary (box / label /
// arrow) is easier for the model than raw canvas primitives.
// ---------------------------------------------------------------------------

export const ElementSchema = z.object({
    kind: z.enum(["box", "diamond", "ellipse", "label", "line", "arrow"]),
    x: z.number().describe("Left edge (box/diamond/ellipse/label) or start x (line/arrow), in canvas pixels"),
    y: z.number().describe("Top edge (box/diamond/ellipse) or text baseline (label) or start y (line/arrow)"),
    width: z.number().describe("Width of a box/diamond/ellipse. 0 for other kinds"),
    height: z.number().describe("Height of a box/diamond/ellipse. 0 for other kinds"),
    x2: z.number().describe("End x for line/arrow. 0 for other kinds"),
    y2: z.number().describe("End y for line/arrow. 0 for other kinds"),
    text: z.string().describe("Text shown inside a box/diamond/ellipse, or the label text. Empty string if none"),
});

export type Element = z.infer<typeof ElementSchema>;

// No .max() on these arrays on purpose. Providers reject schemas with array
// length limits as "too complex", so the cap is applied in code instead (see
// MAX_ELEMENTS and the slicing in elementsToShapes / ai.ts).
export const DiagramOutputSchema = z.object({
    elements: z.array(ElementSchema),
});

export const MAX_ELEMENTS = 80;

export const CleanupOutputSchema = z.object({
    strokes: z.array(
        z.object({
            id: z.number().int(),
            kind: z.enum(["rect", "diamond", "ellipse", "line", "arrow", "keep"]),
        }),
    ),
});

export const ExplainOutputSchema = z.object({
    title: z.string().describe("A short title for what the board shows"),
    summary: z.string().describe("2-4 sentence description of the board"),
    actionItems: z.array(z.string()).describe("Concrete to-dos or takeaways found on the board. Empty if none"),
});

// ---------------------------------------------------------------------------
// Model output -> shapes
// ---------------------------------------------------------------------------

const MARGIN = 20;
const FONT_PX = 20;
const MIN_FONT_PX = 12;
// Average glyph width and line height of the canvas font, relative to its size.
const CHAR_WIDTH = 0.45;
const LINE_HEIGHT = 1.25;
// How much of a shape's bounding box is usable for text. Slanted and curved
// outlines leave less room than a rectangle does.
const TEXT_ROOM = { box: 0.9, ellipse: 0.75, diamond: 0.6 } as const;

function wrap(text: string, maxChars: number): string[] {
    const lines: string[] = [];
    for (const word of text.split(/\s+/)) {
        const last = lines[lines.length - 1];
        if (last !== undefined && last.length + 1 + word.length <= maxChars) {
            lines[lines.length - 1] = `${last} ${word}`;
        } else {
            lines.push(word);
        }
    }
    return lines;
}

/** The largest font size, with word wrapping, at which the text fits the space. */
export function fitLabel(text: string, width: number, height: number): { text: string; fontSize: number } {
    let size = FONT_PX;
    for (;;) {
        const maxChars = Math.max(1, Math.floor(width / (size * CHAR_WIDTH)));
        const lines = wrap(text, maxChars);
        const fits = lines.every((l) => l.length <= maxChars) && lines.length * size * LINE_HEIGHT <= height;
        if (fits || size <= MIN_FONT_PX) return { text: lines.join("\n"), fontSize: size };
        size -= 1;
    }
}

function clamp(n: number, lo: number, hi: number) {
    return Math.min(Math.max(n, lo), Math.max(lo, hi));
}

/**
 * Convert layout elements into canvas shapes, keeping everything inside the
 * visible area and dropping anything that fails shape validation. Shapes with
 * text get a centred label, so no width guessing is needed.
 */
export function elementsToShapes(elements: Element[], viewport: Viewport): ShapeData[] {
    const ox = viewport.x ?? 0;
    const oy = viewport.y ?? 0;
    const minX = ox + MARGIN, maxX = ox + viewport.width - MARGIN;
    const minY = oy + MARGIN, maxY = oy + viewport.height - MARGIN;
    const px = (n: number) => clamp(n, minX, maxX);
    const py = (n: number) => clamp(n, minY, maxY);

    const out: ShapeData[] = [];
    const push = (candidate: unknown) => {
        const parsed = ShapeSchema.safeParse(candidate);
        if (parsed.success) out.push(parsed.data);
    };
    const centredLabel = (label: string, cx: number, cy: number, width: number, height: number) => {
        if (!label.trim()) return;
        const { text, fontSize } = fitLabel(label.trim().slice(0, 60), width, height);
        // y is the first line's baseline, so shift up by half of the extra lines.
        const extra = (text.split("\n").length - 1) * fontSize * LINE_HEIGHT;
        push({ type: "text", text, x: cx, y: cy + fontSize / 3 - extra / 2, fontSize, align: "center" });
    };

    for (const el of elements.slice(0, MAX_ELEMENTS)) {
        switch (el.kind) {
            case "box":
            case "diamond":
            case "ellipse": {
                const x = px(el.x);
                const y = py(el.y);
                const width = clamp(Math.abs(el.width) || 120, 20, maxX - x);
                const height = clamp(Math.abs(el.height) || 60, 20, maxY - y);
                push({ type: el.kind === "box" ? "rect" : el.kind, x, y, width, height });
                const room = TEXT_ROOM[el.kind];
                centredLabel(el.text, x + width / 2, y + height / 2, width * room, height * room);
                break;
            }
            case "label": {
                if (el.text.trim()) {
                    push({ type: "text", text: el.text.trim().slice(0, 120), x: px(el.x), y: py(el.y), fontSize: FONT_PX });
                }
                break;
            }
            case "line":
            case "arrow": {
                const x1 = px(el.x), y1 = py(el.y), x2 = px(el.x2), y2 = py(el.y2);
                // A zero-length connector is invisible noise.
                if (Math.hypot(x2 - x1, y2 - y1) >= 5) {
                    push({ type: el.kind, x1, y1, x2, y2 });
                }
                break;
            }
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Connector snapping. Models aim arrows at where a shape "should" be, and the
// canvas can only draw true circles, so endpoints are often a few pixels off.
// Snapping each endpoint onto the nearest generated shape's edge makes the
// diagram look intentional.
// ---------------------------------------------------------------------------

const SNAP_DISTANCE = 45;

type Pt = { x: number; y: number };

function nearestOnRectEdge(p: Pt, r: { x: number; y: number; width: number; height: number }, toward: Pt): { pt: Pt; dist: number } {
    const x1 = Math.min(r.x, r.x + r.width), x2 = Math.max(r.x, r.x + r.width);
    const y1 = Math.min(r.y, r.y + r.height), y2 = Math.max(r.y, r.y + r.height);
    const cx = Math.min(Math.max(p.x, x1), x2);
    const cy = Math.min(Math.max(p.y, y1), y2);
    if (cx !== p.x || cy !== p.y) {
        // Outside the box: the clamped point is on the boundary.
        return { pt: { x: cx, y: cy }, dist: Math.hypot(p.x - cx, p.y - cy) };
    }
    // Inside the box: leave through the side the connector is heading for, so
    // an arrow pointing right exits the right edge, not whichever is closest.
    const dx = toward.x - p.x, dy = toward.y - p.y;
    if (dx !== 0 || dy !== 0) {
        const tx = dx > 0 ? (x2 - p.x) / dx : dx < 0 ? (x1 - p.x) / dx : Infinity;
        const ty = dy > 0 ? (y2 - p.y) / dy : dy < 0 ? (y1 - p.y) / dy : Infinity;
        const t = Math.min(tx, ty);
        return { pt: { x: p.x + dx * t, y: p.y + dy * t }, dist: t * Math.hypot(dx, dy) };
    }
    const d = [p.x - x1, x2 - p.x, p.y - y1, y2 - p.y];
    const m = Math.min(...d);
    const pt = m === d[0] ? { x: x1, y: p.y } : m === d[1] ? { x: x2, y: p.y } : m === d[2] ? { x: p.x, y: y1 } : { x: p.x, y: y2 };
    return { pt, dist: m };
}

function nearestOnCircleEdge(p: Pt, c: { centerX: number; centerY: number; radius: number }): { pt: Pt; dist: number } {
    const r = Math.abs(c.radius);
    const dx = p.x - c.centerX, dy = p.y - c.centerY;
    const len = Math.hypot(dx, dy) || 1;
    return {
        pt: { x: c.centerX + (dx / len) * r, y: c.centerY + (dy / len) * r },
        dist: Math.abs(len - r),
    };
}

/**
 * Edge point of an ellipse or diamond found by walking the ray from its centre
 * through the point. `norm` is 2 for an ellipse and 1 for a diamond, the only
 * difference between their equations.
 */
function nearestOnRadialEdge(
    p: Pt,
    b: { x: number; y: number; width: number; height: number },
    norm: 1 | 2,
): { pt: Pt; dist: number } {
    const rx = Math.abs(b.width) / 2 || 1, ry = Math.abs(b.height) / 2 || 1;
    const cx = Math.min(b.x, b.x + b.width) + rx, cy = Math.min(b.y, b.y + b.height) + ry;
    const dx = p.x - cx, dy = p.y - cy;
    const len = Math.hypot(dx, dy);
    if (len === 0) return { pt: { x: cx + rx, y: cy }, dist: rx };
    const k = norm === 2 ? Math.hypot(dx / rx, dy / ry) : Math.abs(dx) / rx + Math.abs(dy) / ry;
    const t = 1 / k;
    return { pt: { x: cx + dx * t, y: cy + dy * t }, dist: Math.abs(len - len * t) };
}

export function snapConnectors(shapes: ShapeData[]): ShapeData[] {
    const snap = (p: Pt, toward: Pt): Pt => {
        let best: { pt: Pt; dist: number } | null = null;
        for (const s of shapes) {
            const hit =
                s.type === "rect" ? nearestOnRectEdge(p, s, toward)
                : s.type === "ellipse" ? nearestOnRadialEdge(p, s, 2)
                : s.type === "diamond" ? nearestOnRadialEdge(p, s, 1)
                : s.type === "circle" ? nearestOnCircleEdge(p, s)
                : null;
            if (hit && (!best || hit.dist < best.dist)) best = hit;
        }
        return best && best.dist <= SNAP_DISTANCE ? best.pt : p;
    };
    return shapes.map((s) => {
        if (s.type !== "arrow" && s.type !== "line") return s;
        const from = { x: s.x1, y: s.y1 }, to = { x: s.x2, y: s.y2 };
        const a = snap(from, to);
        const b = snap(to, from);
        // If both ends collapse onto the same point the connector is meaningless.
        if (Math.hypot(b.x - a.x, b.y - a.y) < 5) return s;
        return { ...s, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    });
}

// ---------------------------------------------------------------------------
// Sketch cleanup: the model only classifies; geometry is computed here.
// Letting the model pick coordinates would let it drift from what the user
// actually drew, whereas the stroke's own bounding box can't.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Free space placement. Models are asked not to draw over existing content but
// sometimes do, so collisions are resolved here by moving the whole diagram.
// ---------------------------------------------------------------------------

type Box = { left: number; top: number; right: number; bottom: number };

const GAP = 30;
const SEARCH_STEP = 40;

function shapeBox(s: ShapeData): Box {
    const span = (xs: number[], ys: number[]): Box => ({
        left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys),
    });
    switch (s.type) {
        case "rect":
        case "diamond":
        case "ellipse":
            return span([s.x, s.x + s.width], [s.y, s.y + s.height]);
        case "circle":
            return span([s.centerX - s.radius, s.centerX + s.radius], [s.centerY - s.radius, s.centerY + s.radius]);
        case "line":
        case "arrow":
            return span([s.x1, s.x2], [s.y1, s.y2]);
        case "pencil":
            return span(s.points.map((p) => p.x), s.points.map((p) => p.y));
        case "text": {
            const size = s.fontSize ?? FONT_PX;
            const lines = s.text.split("\n");
            const width = Math.max(...lines.map((l) => l.length)) * size * CHAR_WIDTH;
            const left = s.align === "center" ? s.x - width / 2 : s.x;
            return span([left, left + width], [s.y - size, s.y + (lines.length - 1) * size * LINE_HEIGHT]);
        }
    }
}

function moveShape(s: ShapeData, dx: number, dy: number): ShapeData {
    switch (s.type) {
        case "circle":
            return { ...s, centerX: s.centerX + dx, centerY: s.centerY + dy };
        case "line":
        case "arrow":
            return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy };
        case "pencil":
            return { ...s, points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
        default:
            return { ...s, x: s.x + dx, y: s.y + dy };
    }
}

/**
 * Return the new shapes unchanged if they are clear of the existing ones.
 * Otherwise move them together to the nearest empty spot in the visible area,
 * or below all existing content when the screen has no room.
 */
export function placeInFreeSpace(shapes: ShapeData[], existing: ShapeData[], viewport: Viewport): ShapeData[] {
    if (shapes.length === 0 || existing.length === 0) return shapes;
    const taken = existing.map(shapeBox);
    const boxes = shapes.map(shapeBox);
    const collides = (dx: number, dy: number) =>
        boxes.some((a) => taken.some((b) =>
            a.left + dx < b.right + GAP && a.right + dx > b.left - GAP &&
            a.top + dy < b.bottom + GAP && a.bottom + dy > b.top - GAP));
    if (!collides(0, 0)) return shapes;

    const left = Math.min(...boxes.map((b) => b.left)), right = Math.max(...boxes.map((b) => b.right));
    const top = Math.min(...boxes.map((b) => b.top)), bottom = Math.max(...boxes.map((b) => b.bottom));
    const ox = viewport.x ?? 0, oy = viewport.y ?? 0;

    let best: { dx: number; dy: number; dist: number } | undefined;
    for (let dx = ox + MARGIN - left; dx <= ox + viewport.width - MARGIN - right; dx += SEARCH_STEP) {
        for (let dy = oy + MARGIN - top; dy <= oy + viewport.height - MARGIN - bottom; dy += SEARCH_STEP) {
            const dist = Math.hypot(dx, dy);
            if ((!best || dist < best.dist) && !collides(dx, dy)) best = { dx, dy, dist };
        }
    }
    const dx = best?.dx ?? 0;
    const dy = best?.dy ?? Math.max(...taken.map((b) => b.bottom)) + GAP * 2 - top;
    return shapes.map((s) => moveShape(s, dx, dy));
}

export function strokeBounds(points: { x: number; y: number }[]) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
    return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function cleanStroke(
    kind: "rect" | "diamond" | "ellipse" | "line" | "arrow",
    points: { x: number; y: number }[],
): ShapeData | null {
    if (points.length < 2) return null;
    const b = strokeBounds(points);
    const first = points[0]!;
    const last = points[points.length - 1]!;

    let candidate: unknown;
    if (kind === "line" || kind === "arrow") {
        // Reject degenerate results (e.g. a tiny scribble called an arrow).
        if (Math.hypot(last.x - first.x, last.y - first.y) < 8) return null;
        candidate = { type: kind, x1: first.x, y1: first.y, x2: last.x, y2: last.y };
    } else {
        if (b.width < 8 || b.height < 8) return null;
        candidate = { type: kind, x: b.minX, y: b.minY, width: b.width, height: b.height };
    }

    const parsed = ShapeSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
}

// ---------------------------------------------------------------------------
// Per-user rate limiting. AI calls cost real money and anyone with an account
// can reach the endpoint, so cap the burst rate. In-memory is fine for a
// single instance; swap for Redis if the backend is ever scaled horizontally.
// ---------------------------------------------------------------------------

export function createRateLimiter(limit: number, windowMs: number, now: () => number = Date.now) {
    const hits = new Map<string, number[]>();
    return function check(key: string): { ok: boolean; retryAfterSec: number } {
        const t = now();
        const recent = (hits.get(key) ?? []).filter((ts) => t - ts < windowMs);
        if (recent.length >= limit) {
            hits.set(key, recent);
            return { ok: false, retryAfterSec: Math.ceil((windowMs - (t - recent[0]!)) / 1000) };
        }
        recent.push(t);
        hits.set(key, recent);
        return { ok: true, retryAfterSec: 0 };
    };
}

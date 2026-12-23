/**
 * Pure (network-free) logic behind Scribble's AI features: turning the board
 * into a prompt, and turning model output back into validated canvas shapes.
 *
 * Keeping this separate from the model calls means the part that decides
 * what is allowed to reach the canvas can be unit tested without an API key.
 */
import { z } from "zod";
import { ShapeSchema, parseShapeMessage, type ShapeData, type StoredShape } from "@repo/common/types";

export type Viewport = { width: number; height: number };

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
                return `#${s.id} rect x=${round(s.x)} y=${round(s.y)} w=${round(s.width)} h=${round(s.height)}`;
            case "circle":
                return `#${s.id} circle cx=${round(s.centerX)} cy=${round(s.centerY)} r=${round(Math.abs(s.radius))}`;
            case "text":
                return `#${s.id} text x=${round(s.x)} y=${round(s.y)} "${s.text.replace(/\s+/g, " ")}"`;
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
    kind: z.enum(["box", "ellipse", "label", "line", "arrow"]),
    x: z.number().describe("Left edge (box/ellipse/label) or start x (line/arrow), in canvas pixels"),
    y: z.number().describe("Top edge (box/ellipse) or text baseline (label) or start y (line/arrow)"),
    width: z.number().describe("Box/ellipse width. 0 for other kinds"),
    height: z.number().describe("Box/ellipse height. 0 for other kinds"),
    x2: z.number().describe("End x for line/arrow. 0 for other kinds"),
    y2: z.number().describe("End y for line/arrow. 0 for other kinds"),
    text: z.string().describe("Text shown inside a box/ellipse, or the label text. Empty string if none"),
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
            kind: z.enum(["rect", "circle", "line", "arrow", "keep"]),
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
// The canvas draws text at 20px Outfit; ~0.55em is a good average advance.
const approxTextWidth = (text: string) => Math.round(text.length * FONT_PX * 0.55);

function clamp(n: number, lo: number, hi: number) {
    return Math.min(Math.max(n, lo), Math.max(lo, hi));
}

/**
 * Convert layout elements into canvas shapes, keeping everything inside the
 * viewport and dropping anything that fails shape validation. Boxes and
 * ellipses with text get a centred text shape on top.
 */
export function elementsToShapes(elements: Element[], viewport: Viewport): ShapeData[] {
    const maxX = viewport.width - MARGIN;
    const maxY = viewport.height - MARGIN;
    const px = (n: number) => clamp(n, MARGIN, maxX);
    const py = (n: number) => clamp(n, MARGIN, maxY);

    const out: ShapeData[] = [];
    const push = (candidate: unknown) => {
        const parsed = ShapeSchema.safeParse(candidate);
        if (parsed.success) out.push(parsed.data);
    };

    for (const el of elements.slice(0, MAX_ELEMENTS)) {
        switch (el.kind) {
            case "box": {
                const x = px(el.x);
                const y = py(el.y);
                const width = clamp(Math.abs(el.width), 20, maxX - x);
                const height = clamp(Math.abs(el.height), 20, maxY - y);
                push({ type: "rect", x, y, width, height });
                if (el.text.trim()) {
                    push({
                        type: "text",
                        text: el.text.trim().slice(0, 60),
                        x: Math.max(x + 6, x + width / 2 - approxTextWidth(el.text.trim()) / 2),
                        y: y + height / 2 + FONT_PX / 3,
                    });
                }
                break;
            }
            case "ellipse": {
                // The canvas only draws true circles, so use the smaller side.
                const w = Math.abs(el.width) || 60;
                const h = Math.abs(el.height) || w;
                const radius = clamp(Math.min(w, h) / 2, 10, Math.min(viewport.width, viewport.height) / 2 - MARGIN);
                const cx = clamp(el.x + w / 2, MARGIN + radius, maxX - radius);
                const cy = clamp(el.y + h / 2, MARGIN + radius, maxY - radius);
                push({ type: "circle", centerX: cx, centerY: cy, radius });
                if (el.text.trim()) {
                    push({
                        type: "text",
                        text: el.text.trim().slice(0, 40),
                        x: cx - approxTextWidth(el.text.trim()) / 2,
                        y: cy + FONT_PX / 3,
                    });
                }
                break;
            }
            case "label": {
                if (el.text.trim()) {
                    push({ type: "text", text: el.text.trim().slice(0, 120), x: px(el.x), y: py(el.y) });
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

export function snapConnectors(shapes: ShapeData[]): ShapeData[] {
    const snap = (p: Pt, toward: Pt): Pt => {
        let best: { pt: Pt; dist: number } | null = null;
        for (const s of shapes) {
            const hit = s.type === "rect" ? nearestOnRectEdge(p, s, toward) : s.type === "circle" ? nearestOnCircleEdge(p, s) : null;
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

export function strokeBounds(points: { x: number; y: number }[]) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
    return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function cleanStroke(
    kind: "rect" | "circle" | "line" | "arrow",
    points: { x: number; y: number }[],
): ShapeData | null {
    if (points.length < 2) return null;
    const b = strokeBounds(points);
    const first = points[0]!;
    const last = points[points.length - 1]!;

    let candidate: unknown;
    if (kind === "rect") {
        candidate = { type: "rect", x: b.minX, y: b.minY, width: b.width, height: b.height };
    } else if (kind === "circle") {
        const radius = Math.max(b.width, b.height) / 2;
        candidate = {
            type: "circle",
            centerX: b.minX + b.width / 2,
            centerY: b.minY + b.height / 2,
            radius,
        };
    } else {
        candidate = { type: kind, x1: first.x, y1: first.y, x2: last.x, y2: last.y };
    }

    // Reject degenerate results (e.g. a tiny scribble called a rectangle).
    if ((kind === "rect" || kind === "circle") && (b.width < 8 || b.height < 8)) return null;
    if ((kind === "line" || kind === "arrow") && Math.hypot(last.x - first.x, last.y - first.y) < 8) return null;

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

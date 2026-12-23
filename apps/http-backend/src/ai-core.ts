/**
 * Pure (network-free) logic behind Scribble's AI features: turning the board
 * into a prompt, and turning model output back into validated canvas shapes.
 *
 * Keeping this separate from the Anthropic calls means the part that decides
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

export const DiagramOutputSchema = z.object({
    elements: z.array(ElementSchema).max(80),
});

export const CleanupOutputSchema = z.object({
    strokes: z.array(
        z.object({
            id: z.number().int(),
            kind: z.enum(["rect", "circle", "line", "arrow", "keep"]),
        }),
    ).max(200),
});

export const ExplainOutputSchema = z.object({
    title: z.string().describe("A short title for what the board shows"),
    summary: z.string().describe("2-4 sentence description of the board"),
    actionItems: z.array(z.string()).max(20).describe("Concrete to-dos or takeaways found on the board. Empty if none"),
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

    for (const el of elements) {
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

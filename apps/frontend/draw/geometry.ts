import { DEFAULT_FONT_SIZE, type Bounds, type LineShape, type Pt, type Shape, type TextShape } from "./types";

// ---------------------------------------------------------------------------
// Text measuring. The engine installs a real canvas based measurer once the
// font is ready; the fallback keeps these functions usable in tests.
// ---------------------------------------------------------------------------

type Measurer = (text: string, fontSize: number) => number;
let measure: Measurer = (text, fontSize) => text.length * fontSize * 0.5;

export function setTextMeasurer(fn: Measurer) {
    measure = fn;
}

export const LINE_HEIGHT = 1.25;
/** Distance from the top of a text box to the first baseline, in font sizes. */
export const BASELINE = 0.95;

export function fontSizeOf(shape: TextShape) {
    return shape.fontSize ?? DEFAULT_FONT_SIZE;
}

export function textBounds(shape: TextShape): Bounds {
    const fontSize = fontSizeOf(shape);
    const lines = shape.text.split("\n");
    const width = Math.max(...lines.map((l) => measure(l, fontSize)), fontSize * 0.5);
    const height = lines.length * fontSize * LINE_HEIGHT;
    const left = shape.align === "center" ? shape.x - width / 2 : shape.x;
    return { x: left, y: shape.y - fontSize * BASELINE, width, height };
}

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

function norm(x: number, y: number, w: number, h: number): Bounds {
    return { x: Math.min(x, x + w), y: Math.min(y, y + h), width: Math.abs(w), height: Math.abs(h) };
}

function pointsBounds(points: Pt[]): Bounds {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function boundsOf(shape: Shape): Bounds {
    switch (shape.type) {
        case "rect":
        case "diamond":
        case "ellipse":
            return norm(shape.x, shape.y, shape.width, shape.height);
        case "circle": {
            const r = Math.abs(shape.radius);
            return { x: shape.centerX - r, y: shape.centerY - r, width: r * 2, height: r * 2 };
        }
        case "line":
        case "arrow":
            return pointsBounds([{ x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }]);
        case "pencil":
            return pointsBounds(shape.points);
        case "text":
            return textBounds(shape);
    }
}

export function unionBounds(list: Bounds[]): Bounds | null {
    if (list.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of list) {
        minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width); maxY = Math.max(maxY, b.y + b.height);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function boundsContain(outer: Bounds, inner: Bounds) {
    return (
        inner.x >= outer.x && inner.y >= outer.y &&
        inner.x + inner.width <= outer.x + outer.width &&
        inner.y + inner.height <= outer.y + outer.height
    );
}

export function boundsIntersect(a: Bounds, b: Bounds) {
    return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
}

export function rectFromPoints(a: Pt, b: Pt): Bounds {
    return norm(a.x, a.y, b.x - a.x, b.y - a.y);
}

// ---------------------------------------------------------------------------
// Hit testing
// ---------------------------------------------------------------------------

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
    const l2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
    if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
    return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y)));
}

function pointInPolygon(p: Pt, poly: Pt[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i]!, b = poly[j]!;
        if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
}

export function isFilled(shape: Shape) {
    return !!shape.fill && shape.fill !== "transparent";
}

function diamondPoints(b: Bounds): Pt[] {
    return [
        { x: b.x + b.width / 2, y: b.y },
        { x: b.x + b.width, y: b.y + b.height / 2 },
        { x: b.x + b.width / 2, y: b.y + b.height },
        { x: b.x, y: b.y + b.height / 2 },
    ];
}

function distToPolyline(p: Pt, pts: Pt[], closed: boolean) {
    let best = Infinity;
    const n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
        best = Math.min(best, distToSegment(p, pts[i]!, pts[(i + 1) % pts.length]!));
    }
    return best;
}

/** Whether `p` is on (or, for filled shapes, inside) the shape, within `tol` board units. */
export function hitTest(shape: Shape, p: Pt, tol: number): boolean {
    switch (shape.type) {
        case "rect": {
            const b = boundsOf(shape);
            if (isFilled(shape) && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height) return true;
            const corners = [
                { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y },
                { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
            ];
            return distToPolyline(p, corners, true) <= tol;
        }
        case "diamond": {
            const pts = diamondPoints(boundsOf(shape));
            return (isFilled(shape) && pointInPolygon(p, pts)) || distToPolyline(p, pts, true) <= tol;
        }
        case "ellipse":
        case "circle": {
            const b = boundsOf(shape);
            const rx = b.width / 2 || 0.5, ry = b.height / 2 || 0.5;
            const k = Math.hypot((p.x - (b.x + rx)) / rx, (p.y - (b.y + ry)) / ry);
            if (isFilled(shape) && k <= 1) return true;
            // |k - 1| is distance to the edge as a fraction of the radius.
            return Math.abs(k - 1) * Math.min(rx, ry) <= tol;
        }
        case "line":
        case "arrow":
            return distToSegment(p, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }) <= tol;
        case "pencil":
            return distToPolyline(p, shape.points, false) <= tol + (shape.strokeWidth ?? 2);
        case "text": {
            const b = textBounds(shape);
            return p.x >= b.x - tol && p.x <= b.x + b.width + tol && p.y >= b.y - tol && p.y <= b.y + b.height + tol;
        }
    }
}

// ---------------------------------------------------------------------------
// Transforms. All of them return a new object, never mutate: the renderer
// caches the rough drawing of each shape object and relies on that.
// ---------------------------------------------------------------------------

export function translate(shape: Shape, dx: number, dy: number): Shape {
    switch (shape.type) {
        case "rect":
        case "diamond":
        case "ellipse":
        case "text":
            return { ...shape, x: shape.x + dx, y: shape.y + dy };
        case "circle":
            return { ...shape, centerX: shape.centerX + dx, centerY: shape.centerY + dy };
        case "line":
        case "arrow":
            return { ...shape, x1: shape.x1 + dx, y1: shape.y1 + dy, x2: shape.x2 + dx, y2: shape.y2 + dy };
        case "pencil":
            return { ...shape, points: shape.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
    }
}

const MIN_SIZE = 4;

/** Map a shape from the box `from` onto the box `to` (used by the resize handles). */
export function resizeShape(shape: Shape, from: Bounds, to: Bounds): Shape {
    const sx = from.width > 0 ? to.width / from.width : 1;
    const sy = from.height > 0 ? to.height / from.height : 1;
    const mx = (x: number) => to.x + (x - from.x) * sx;
    const my = (y: number) => to.y + (y - from.y) * sy;

    switch (shape.type) {
        case "rect":
        case "diamond":
        case "ellipse":
            return { ...shape, x: to.x, y: to.y, width: Math.max(to.width, MIN_SIZE), height: Math.max(to.height, MIN_SIZE) };
        case "circle": {
            // A resized circle can stop being round, so it becomes an ellipse.
            const { stroke, fill, strokeWidth, roughness, seed } = shape;
            return { type: "ellipse", stroke, fill, strokeWidth, roughness, seed, x: to.x, y: to.y, width: Math.max(to.width, MIN_SIZE), height: Math.max(to.height, MIN_SIZE) };
        }
        case "line":
        case "arrow":
            return { ...shape, x1: mx(shape.x1), y1: my(shape.y1), x2: mx(shape.x2), y2: my(shape.y2) };
        case "pencil":
            return { ...shape, points: shape.points.map((p) => ({ x: mx(p.x), y: my(p.y) })) };
        case "text": {
            const fontSize = Math.max(8, Math.min(200, Math.round(fontSizeOf(shape) * sy)));
            const x = shape.align === "center" ? to.x + to.width / 2 : to.x;
            return { ...shape, fontSize, x, y: to.y + fontSize * BASELINE };
        }
    }
}

export function setEndpoint(shape: LineShape, which: "start" | "end", p: Pt): Shape {
    return which === "start" ? { ...shape, x1: p.x, y1: p.y } : { ...shape, x2: p.x, y2: p.y };
}

// ---------------------------------------------------------------------------
// Resize handles
// ---------------------------------------------------------------------------

export type HandleName = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const HANDLES: HandleName[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export function handlePoint(b: Bounds, h: HandleName): Pt {
    const x = h.includes("w") ? b.x : h.includes("e") ? b.x + b.width : b.x + b.width / 2;
    const y = h.includes("n") ? b.y : h.includes("s") ? b.y + b.height : b.y + b.height / 2;
    return { x, y };
}

/** New bounds after dragging handle `h` of box `b` to point `p`. */
export function dragHandle(b: Bounds, h: HandleName, p: Pt): Bounds {
    let left = b.x, right = b.x + b.width, top = b.y, bottom = b.y + b.height;
    if (h.includes("w")) left = Math.min(p.x, right - MIN_SIZE);
    if (h.includes("e")) right = Math.max(p.x, left + MIN_SIZE);
    if (h.includes("n")) top = Math.min(p.y, bottom - MIN_SIZE);
    if (h.includes("s")) bottom = Math.max(p.y, top + MIN_SIZE);
    return { x: left, y: top, width: right - left, height: bottom - top };
}

// ---------------------------------------------------------------------------
// Freehand strokes
// ---------------------------------------------------------------------------

/** Drop points closer than `minDist` to the previous kept point, always keeping the last. */
export function simplifyPoints(points: Pt[], minDist: number): Pt[] {
    if (points.length <= 2) return points;
    const out: Pt[] = [points[0]!];
    for (let i = 1; i < points.length - 1; i++) {
        const last = out[out.length - 1]!;
        if (Math.hypot(points[i]!.x - last.x, points[i]!.y - last.y) >= minDist) out.push(points[i]!);
    }
    out.push(points[points.length - 1]!);
    return out;
}

/** Constrain a drag to a square, or snap a line to the nearest 15 degrees. */
export function constrainSquare(start: Pt, p: Pt): Pt {
    const dx = p.x - start.x, dy = p.y - start.y;
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: start.x + Math.sign(dx || 1) * size, y: start.y + Math.sign(dy || 1) * size };
}

export function snapAngle(start: Pt, p: Pt): Pt {
    const dx = p.x - start.x, dy = p.y - start.y;
    const len = Math.hypot(dx, dy);
    const step = Math.PI / 12;
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    return { x: start.x + Math.cos(angle) * len, y: start.y + Math.sin(angle) * len };
}

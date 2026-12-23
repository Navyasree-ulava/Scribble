import { describe, expect, it } from "vitest";
import {
    boundsContain,
    boundsOf,
    constrainSquare,
    dragHandle,
    handlePoint,
    hitTest,
    resizeShape,
    setEndpoint,
    simplifyPoints,
    snapAngle,
    textBounds,
    translate,
    unionBounds,
} from "../draw/geometry";
import type { Shape } from "../draw/types";

const rect = (o: Partial<import("../draw/types").BoxShape> = {}): Shape => ({ type: "rect", x: 100, y: 100, width: 200, height: 100, ...o });

describe("boundsOf", () => {
    it("normalises rectangles drawn right to left", () => {
        expect(boundsOf({ type: "rect", x: 300, y: 200, width: -200, height: -100 })).toEqual({ x: 100, y: 100, width: 200, height: 100 });
    });

    it("covers circles, lines and strokes", () => {
        expect(boundsOf({ type: "circle", centerX: 50, centerY: 50, radius: 10 })).toEqual({ x: 40, y: 40, width: 20, height: 20 });
        expect(boundsOf({ type: "arrow", x1: 10, y1: 80, x2: 60, y2: 20 })).toEqual({ x: 10, y: 20, width: 50, height: 60 });
        expect(boundsOf({ type: "pencil", points: [{ x: 5, y: 5 }, { x: 25, y: 15 }] })).toEqual({ x: 5, y: 5, width: 20, height: 10 });
    });

    it("places text relative to its baseline and alignment", () => {
        const left = textBounds({ type: "text", text: "abcd", x: 100, y: 100, fontSize: 20 });
        const centre = textBounds({ type: "text", text: "abcd", x: 100, y: 100, fontSize: 20, align: "center" });
        expect(left.x).toBe(100);
        expect(centre.x).toBeCloseTo(100 - centre.width / 2);
        expect(left.y).toBeLessThan(100); // top of the box is above the baseline
    });

    it("unions and compares boxes", () => {
        const u = unionBounds([{ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 10, height: 10 }])!;
        expect(u).toEqual({ x: 0, y: 0, width: 30, height: 30 });
        expect(boundsContain(u, { x: 5, y: 5, width: 5, height: 5 })).toBe(true);
        expect(boundsContain({ x: 5, y: 5, width: 5, height: 5 }, u)).toBe(false);
        expect(unionBounds([])).toBeNull();
    });
});

describe("hitTest", () => {
    it("hits an unfilled rectangle on its outline but not inside", () => {
        expect(hitTest(rect(), { x: 100, y: 150 }, 6)).toBe(true); // left edge
        expect(hitTest(rect(), { x: 200, y: 150 }, 6)).toBe(false); // empty middle
    });

    it("hits the inside of a filled rectangle", () => {
        expect(hitTest(rect({ fill: "#ffc9c9" }), { x: 200, y: 150 }, 6)).toBe(true);
    });

    it("tests ellipses and diamonds against their real edge, not the box", () => {
        const ellipse: Shape = { type: "ellipse", x: 0, y: 0, width: 200, height: 100 };
        expect(hitTest(ellipse, { x: 0, y: 50 }, 6)).toBe(true); // left tip
        expect(hitTest(ellipse, { x: 2, y: 2 }, 6)).toBe(false); // bounding box corner is empty
        const diamond: Shape = { type: "diamond", x: 0, y: 0, width: 100, height: 100 };
        expect(hitTest(diamond, { x: 50, y: 0 }, 6)).toBe(true); // top vertex
        expect(hitTest(diamond, { x: 2, y: 2 }, 6)).toBe(false);
        expect(hitTest({ ...diamond, fill: "#a5d8ff" }, { x: 50, y: 50 }, 6)).toBe(true);
    });

    it("hits lines and strokes within tolerance", () => {
        expect(hitTest({ type: "line", x1: 0, y1: 0, x2: 100, y2: 0 }, { x: 50, y: 4 }, 6)).toBe(true);
        expect(hitTest({ type: "line", x1: 0, y1: 0, x2: 100, y2: 0 }, { x: 50, y: 30 }, 6)).toBe(false);
        const stroke: Shape = { type: "pencil", points: [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }] };
        expect(hitTest(stroke, { x: 25, y: 25 }, 4)).toBe(true);
        expect(hitTest(stroke, { x: 50, y: 5 }, 4)).toBe(false);
    });

    it("hits text anywhere in its box", () => {
        const text: Shape = { type: "text", text: "hello", x: 100, y: 100, fontSize: 20 };
        expect(hitTest(text, { x: 110, y: 95 }, 4)).toBe(true);
        expect(hitTest(text, { x: 400, y: 100 }, 4)).toBe(false);
    });
});

describe("transforms", () => {
    it("translate returns a new shape and leaves the old one alone", () => {
        const before = rect();
        const after = translate(before, 10, -5);
        expect(after).not.toBe(before);
        expect(after).toMatchObject({ x: 110, y: 95 });
        expect(before).toMatchObject({ x: 100, y: 100 });
    });

    it("resizes boxes and scales strokes with the box", () => {
        const from = { x: 0, y: 0, width: 100, height: 100 };
        const to = { x: 0, y: 0, width: 200, height: 50 };
        expect(resizeShape({ type: "rect", x: 0, y: 0, width: 100, height: 100 }, from, to)).toMatchObject({ width: 200, height: 50 });
        const stroke: Shape = { type: "pencil", points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] };
        expect(resizeShape(stroke, from, to)).toEqual({ type: "pencil", points: [{ x: 0, y: 0 }, { x: 200, y: 50 }] });
    });

    it("turns a resized legacy circle into an ellipse and keeps its style", () => {
        const circle: Shape = { type: "circle", centerX: 50, centerY: 50, radius: 50, stroke: "#e03131" };
        const out = resizeShape(circle, { x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 200, height: 100 });
        expect(out).toEqual({ type: "ellipse", stroke: "#e03131", x: 0, y: 0, width: 200, height: 100 });
    });

    it("scales text size when its box is resized", () => {
        const text: Shape = { type: "text", text: "hi", x: 0, y: 20, fontSize: 20 };
        const out = resizeShape(text, { x: 0, y: 0, width: 20, height: 25 }, { x: 0, y: 0, width: 40, height: 50 });
        expect(out).toMatchObject({ type: "text", fontSize: 40 });
    });

    it("moves one end of an arrow", () => {
        const arrow = { type: "arrow", x1: 0, y1: 0, x2: 10, y2: 10 } as Shape & { type: "arrow" } as import("../draw/types").LineShape;
        expect(setEndpoint(arrow, "end", { x: 50, y: 60 })).toMatchObject({ x1: 0, y1: 0, x2: 50, y2: 60 });
    });
});

describe("resize handles", () => {
    const box = { x: 100, y: 100, width: 200, height: 100 };

    it("places handles on the corners and edge midpoints", () => {
        expect(handlePoint(box, "nw")).toEqual({ x: 100, y: 100 });
        expect(handlePoint(box, "se")).toEqual({ x: 300, y: 200 });
        expect(handlePoint(box, "n")).toEqual({ x: 200, y: 100 });
        expect(handlePoint(box, "e")).toEqual({ x: 300, y: 150 });
    });

    it("keeps the opposite side fixed while dragging", () => {
        expect(dragHandle(box, "se", { x: 400, y: 300 })).toEqual({ x: 100, y: 100, width: 300, height: 200 });
        expect(dragHandle(box, "nw", { x: 50, y: 60 })).toEqual({ x: 50, y: 60, width: 250, height: 140 });
        expect(dragHandle(box, "e", { x: 350, y: 999 })).toEqual({ x: 100, y: 100, width: 250, height: 100 });
    });

    it("never collapses below a minimum size", () => {
        const b = dragHandle(box, "e", { x: 0, y: 0 });
        expect(b.width).toBeGreaterThan(0);
    });
});

describe("freehand and constraints", () => {
    it("drops points that are too close and keeps the end", () => {
        const pts = Array.from({ length: 100 }, (_, i) => ({ x: i * 0.1, y: 0 }));
        const out = simplifyPoints(pts, 1);
        expect(out.length).toBeLessThan(20);
        expect(out[0]).toEqual(pts[0]);
        expect(out[out.length - 1]).toEqual(pts[99]);
    });

    it("constrains a drag to a square", () => {
        expect(constrainSquare({ x: 0, y: 0 }, { x: 100, y: 40 })).toEqual({ x: 100, y: 100 });
        expect(constrainSquare({ x: 0, y: 0 }, { x: -30, y: 80 })).toEqual({ x: -80, y: 80 });
    });

    it("snaps a nearly horizontal line to horizontal", () => {
        const p = snapAngle({ x: 0, y: 0 }, { x: 100, y: 4 });
        expect(p.y).toBeCloseTo(0, 5);
        expect(p.x).toBeCloseTo(Math.hypot(100, 4), 5);
    });
});

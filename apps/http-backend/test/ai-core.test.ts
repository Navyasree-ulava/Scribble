import { describe, expect, it } from "vitest";
import {
    cleanStroke,
    createRateLimiter,
    describeShapes,
    elementsToShapes,
    rowsToShapes,
    snapConnectors,
    type Element, fitLabel, placeInFreeSpace } from "../src/ai-core.js";
import { ShapeSchema, WsClientMessageSchema, parseShapeMessage } from "@repo/common/types";

const viewport = { width: 1000, height: 600 };
const el = (o: Partial<Element>): Element => ({
    kind: "box", x: 0, y: 0, width: 0, height: 0, x2: 0, y2: 0, text: "", ...o,
});

describe("shape schema", () => {
    it("accepts every supported shape", () => {
        const shapes = [
            { type: "rect", x: 1, y: 2, width: 3, height: 4 },
            { type: "circle", centerX: 1, centerY: 2, radius: 3 },
            { type: "ellipse", x: 1, y: 2, width: 3, height: 4, stroke: "#e03131", fill: "transparent", strokeWidth: 2, roughness: 1, seed: 42 },
            { type: "diamond", x: 1, y: 2, width: 3, height: 4 },
            { type: "text", text: "centred", x: 5, y: 6, fontSize: 24, align: "center" },
            { type: "pencil", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
            { type: "text", text: "hi", x: 0, y: 0 },
            { type: "line", x1: 0, y1: 0, x2: 5, y2: 5 },
            { type: "arrow", x1: 0, y1: 0, x2: 5, y2: 5 },
        ];
        for (const s of shapes) expect(ShapeSchema.safeParse(s).success).toBe(true);
    });

    it("rejects unsafe style values", () => {
        const base = { type: "rect", x: 0, y: 0, width: 1, height: 1 };
        expect(ShapeSchema.safeParse({ ...base, stroke: "url(javascript:alert(1))" }).success).toBe(false);
        expect(ShapeSchema.safeParse({ ...base, strokeWidth: 500 }).success).toBe(false);
        expect(ShapeSchema.safeParse({ ...base, seed: -1 }).success).toBe(false);
    });

    it("rejects unknown types, NaN, and absurd coordinates", () => {
        expect(ShapeSchema.safeParse({ type: "star" }).success).toBe(false);
        expect(ShapeSchema.safeParse({ type: "rect", x: NaN, y: 0, width: 1, height: 1 }).success).toBe(false);
        expect(ShapeSchema.safeParse({ type: "rect", x: 1e9, y: 0, width: 1, height: 1 }).success).toBe(false);
    });

    it("parseShapeMessage returns null for corrupt rows instead of throwing", () => {
        expect(parseShapeMessage("not json")).toBeNull();
        expect(parseShapeMessage(JSON.stringify({ shape: { type: "nope" } }))).toBeNull();
        expect(parseShapeMessage(JSON.stringify({ shape: { type: "text", text: "ok", x: 1, y: 2 } }))).not.toBeNull();
    });
});

describe("websocket message schema", () => {
    it("coerces numeric room ids and rejects bad input", () => {
        expect(WsClientMessageSchema.safeParse({ type: "join", roomId: "7" }).success).toBe(true);
        expect(WsClientMessageSchema.safeParse({ type: "join", roomId: -1 }).success).toBe(false);
        expect(WsClientMessageSchema.safeParse({ type: "delete", roomId: 1 }).success).toBe(false);
        expect(WsClientMessageSchema.safeParse({ type: "update", roomId: 1, id: 2, message: "{}" }).success).toBe(true);
        expect(WsClientMessageSchema.safeParse({ type: "update", roomId: 1, message: "{}" }).success).toBe(false);
        expect(WsClientMessageSchema.safeParse({ type: "chat", roomId: 1, message: "{}", clientId: "abc" }).success).toBe(true);
        expect(WsClientMessageSchema.safeParse({ type: "hack" }).success).toBe(false);
    });
});

describe("rowsToShapes / describeShapes", () => {
    const rows = [
        { id: 1, message: JSON.stringify({ shape: { type: "rect", x: 10, y: 20, width: 100, height: 50 } }) },
        { id: 2, message: "garbage" },
        { id: 3, message: JSON.stringify({ shape: { type: "text", text: "Hello", x: 5, y: 5 } }) },
    ];

    it("skips unreadable rows but keeps ids of the rest", () => {
        expect(rowsToShapes(rows).map((s) => s.id)).toEqual([1, 3]);
    });

    it("describes an empty board", () => {
        expect(describeShapes([])).toContain("empty");
    });

    it("includes ids and content", () => {
        const text = describeShapes(rowsToShapes(rows));
        expect(text).toContain("#1 rect");
        expect(text).toContain('"Hello"');
    });

    it("samples long strokes instead of dumping every point", () => {
        const points = Array.from({ length: 2000 }, (_, i) => ({ x: i, y: i }));
        const text = describeShapes([{ id: 9, type: "pencil", points }]);
        expect(text.split("(").length - 1).toBeLessThanOrEqual(12);
    });
});

describe("elementsToShapes", () => {
    it("turns a labelled box into a rect plus centred text", () => {
        const out = elementsToShapes([el({ kind: "box", x: 100, y: 100, width: 140, height: 60, text: "Login" })], viewport);
        expect(out.map((s) => s.type)).toEqual(["rect", "text"]);
        const label = out[1]!;
        if (label.type !== "text") throw new Error("expected text");
        expect(label.align).toBe("center");
        expect(label.x).toBe(170); // horizontal centre of the box
    });

    it("draws diamonds for decisions", () => {
        const out = elementsToShapes([el({ kind: "diamond", x: 100, y: 100, width: 140, height: 90, text: "OK?" })], viewport);
        expect(out.map((s) => s.type)).toEqual(["diamond", "text"]);
    });

    it("places shapes inside the scrolled visible area, not at the board origin", () => {
        const scrolled = { x: 3000, y: -2000, width: 1000, height: 600 };
        const out = elementsToShapes([el({ kind: "box", x: 0, y: 0, width: 100, height: 50 })], scrolled);
        const rect = out[0]!;
        if (rect.type !== "rect") throw new Error("expected rect");
        expect(rect.x).toBeGreaterThanOrEqual(3000);
        expect(rect.y).toBeGreaterThanOrEqual(-2000);
    });

    it("keeps everything inside the viewport", () => {
        const out = elementsToShapes([el({ kind: "box", x: 5000, y: -300, width: 400, height: 400 })], viewport);
        const rect = out[0]!;
        if (rect.type !== "rect") throw new Error("expected rect");
        expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.width);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.y + rect.height).toBeLessThanOrEqual(viewport.height);
    });

    it("drops zero-length arrows and empty labels", () => {
        const out = elementsToShapes([
            el({ kind: "arrow", x: 100, y: 100, x2: 100, y2: 101 }),
            el({ kind: "label", x: 50, y: 50, text: "   " }),
        ], viewport);
        expect(out).toEqual([]);
    });

    it("never emits a shape that fails the schema, even for NaN input", () => {
        const out = elementsToShapes([el({ kind: "box", x: NaN, y: Infinity, width: NaN, height: 10 })], viewport);
        for (const s of out) expect(ShapeSchema.safeParse(s).success).toBe(true);
    });

    it("keeps the real width and height of ellipses", () => {
        const out = elementsToShapes([el({ kind: "ellipse", x: 200, y: 200, width: 100, height: 60 })], viewport);
        expect(out[0]).toEqual({ type: "ellipse", x: 200, y: 200, width: 100, height: 60 });
    });
});

describe("cleanStroke", () => {
    const square = [{ x: 10, y: 10 }, { x: 110, y: 12 }, { x: 108, y: 90 }, { x: 11, y: 88 }, { x: 10, y: 10 }];

    it("snaps a rough rectangle to its bounding box", () => {
        expect(cleanStroke("rect", square)).toEqual({ type: "rect", x: 10, y: 10, width: 100, height: 80 });
    });

    it("fits ellipses and diamonds to the stroke bounds", () => {
        expect(cleanStroke("ellipse", square)).toEqual({ type: "ellipse", x: 10, y: 10, width: 100, height: 80 });
        expect(cleanStroke("diamond", square)).toEqual({ type: "diamond", x: 10, y: 10, width: 100, height: 80 });
    });

    it("uses stroke endpoints for lines and arrows", () => {
        expect(cleanStroke("arrow", [{ x: 0, y: 0 }, { x: 50, y: 3 }, { x: 100, y: 0 }])).toEqual({
            type: "arrow", x1: 0, y1: 0, x2: 100, y2: 0,
        });
    });

    it("rejects tiny or degenerate results", () => {
        expect(cleanStroke("rect", [{ x: 0, y: 0 }, { x: 3, y: 3 }])).toBeNull();
        expect(cleanStroke("line", [{ x: 0, y: 0 }, { x: 2, y: 2 }])).toBeNull();
        expect(cleanStroke("ellipse", [{ x: 0, y: 0 }])).toBeNull();
    });
});

describe("rate limiter", () => {
    it("blocks after the limit and recovers when the window passes", () => {
        let t = 0;
        const check = createRateLimiter(2, 1000, () => t);
        expect(check("u").ok).toBe(true);
        expect(check("u").ok).toBe(true);
        const blocked = check("u");
        expect(blocked.ok).toBe(false);
        expect(blocked.retryAfterSec).toBe(1);
        expect(check("other").ok).toBe(true); // per-user
        t = 1001;
        expect(check("u").ok).toBe(true);
    });
});

describe("snapConnectors", () => {
    const box = { type: "rect" as const, x: 100, y: 100, width: 100, height: 60 };
    const circle = { type: "circle" as const, centerX: 400, centerY: 130, radius: 30 };

    it("pulls an endpoint that stops short onto a circle's edge", () => {
        const [, arrow] = snapConnectors([circle, { type: "arrow", x1: 200, y1: 130, x2: 340, y2: 130 }]);
        if (arrow!.type !== "arrow") throw new Error("expected arrow");
        expect(arrow!.x2).toBeCloseTo(370); // circle left edge: 400 - 30
    });

    it("moves an endpoint that is inside a box out to its edge", () => {
        const [, arrow] = snapConnectors([box, { type: "arrow", x1: 180, y1: 130, x2: 300, y2: 130 }]);
        if (arrow!.type !== "arrow") throw new Error("expected arrow");
        expect(arrow!.x1).toBe(200); // exits through the side it points at
    });

    it("leaves endpoints far from any shape alone", () => {
        const far = { type: "arrow" as const, x1: 700, y1: 500, x2: 900, y2: 500 };
        expect(snapConnectors([box, far])[1]).toEqual(far);
    });

    it("snaps onto the real edge of an ellipse and a diamond", () => {
        const ellipse = { type: "ellipse" as const, x: 300, y: 100, width: 200, height: 60 };
        const [, toEllipse] = snapConnectors([ellipse, { type: "arrow", x1: 200, y1: 130, x2: 320, y2: 130 }]);
        if (toEllipse!.type !== "arrow") throw new Error("expected arrow");
        expect(toEllipse!.x2).toBeCloseTo(300, 0); // left tip of the ellipse, not its bounding box

        const diamond = { type: "diamond" as const, x: 300, y: 100, width: 100, height: 100 };
        const [, toDiamond] = snapConnectors([diamond, { type: "arrow", x1: 200, y1: 150, x2: 330, y2: 150 }]);
        if (toDiamond!.type !== "arrow") throw new Error("expected arrow");
        expect(toDiamond!.x2).toBeCloseTo(300, 0); // left vertex
    });

    it("does not touch non-connector shapes", () => {
        expect(snapConnectors([box, circle])).toEqual([box, circle]);
    });
});

describe("fitLabel", () => {
    it("keeps the normal size when the text already fits", () => {
        expect(fitLabel("Login", 150, 60)).toEqual({ text: "Login", fontSize: 20 });
    });

    it("wraps long text onto more lines", () => {
        expect(fitLabel("Enter your credentials", 110, 80).text.split("\n").length).toBeGreaterThan(1);
    });

    it("shrinks a single long word that cannot wrap", () => {
        const { text, fontSize } = fitLabel("Authentication", 100, 60);
        expect(text).toBe("Authentication");
        expect(fontSize).toBeLessThan(20);
    });
});

describe("placeInFreeSpace", () => {
    const viewport = { x: 0, y: 0, width: 1000, height: 800 };
    const rect = (x: number, y: number, width = 200, height = 100) => ({ type: "rect" as const, x, y, width, height });
    const overlaps = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) =>
        a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

    it("leaves a diagram alone when nothing is in the way", () => {
        const shapes = [rect(600, 500)];
        expect(placeInFreeSpace(shapes, [rect(20, 20)], viewport)).toBe(shapes);
    });

    it("moves colliding shapes together into empty space on screen", () => {
        const out = placeInFreeSpace([rect(100, 100), rect(100, 260)], [rect(150, 150)], viewport) as ReturnType<typeof rect>[];
        expect(out.every((s) => !overlaps(s, rect(150, 150)))).toBe(true);
        expect(out[1]!.y - out[0]!.y).toBe(160); // the layout is preserved
        expect(out.every((s) => s.x >= 0 && s.y >= 0 && s.x + s.width <= 1000 && s.y + s.height <= 800)).toBe(true);
    });

    it("goes below existing content when the screen is full", () => {
        const out = placeInFreeSpace([rect(100, 100)], [rect(0, 0, 1000, 800)], viewport) as ReturnType<typeof rect>[];
        expect(out[0]!.y).toBeGreaterThan(800);
    });
});

export type Pt = { x: number; y: number };

export type Bounds = { x: number; y: number; width: number; height: number };

/** Optional look of a shape. Missing values fall back to DEFAULT_STYLE. */
export type Style = {
    stroke?: string;
    fill?: string;
    strokeWidth?: number;
    roughness?: number;
    seed?: number;
};

export type BoxShape = { type: "rect" | "diamond" | "ellipse"; x: number; y: number; width: number; height: number } & Style;
export type CircleShape = { type: "circle"; centerX: number; centerY: number; radius: number } & Style;
export type PencilShape = { type: "pencil"; points: Pt[] } & Style;
export type TextShape = { type: "text"; text: string; x: number; y: number; fontSize?: number; align?: "left" | "center" } & Style;
export type LineShape = { type: "line" | "arrow"; x1: number; y1: number; x2: number; y2: number } & Style;

export type Shape = BoxShape | CircleShape | PencilShape | TextShape | LineShape;

/**
 * One thing on the board. `cid` is its identity on this client and across
 * collaborators, chosen by whoever drew it, so it exists before the server
 * has saved the shape. `id` is the database id and appears once saved.
 */
export type El = {
    cid: string;
    id?: number;
    shape: Shape;
    /** True once a "chat" message for it has been sent on the current socket. */
    sent?: boolean;
    /** Changed locally but not yet sent, because it had no id or the socket was down. */
    dirty?: boolean;
};

export type Tool =
    | "select"
    | "hand"
    | "rect"
    | "diamond"
    | "ellipse"
    | "arrow"
    | "line"
    | "pencil"
    | "text"
    | "eraser";

export const DEFAULT_STYLE = {
    stroke: "#1e1e1e",
    fill: "transparent",
    strokeWidth: 2,
    roughness: 1,
};

export const DEFAULT_FONT_SIZE = 24;

export const STROKE_COLORS = ["#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5"];
export const FILL_COLORS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99", "#eebefa"];
export const STROKE_WIDTHS = [1, 2, 4];
// Excalidraw calls these architect, artist and cartoonist.
export const ROUGHNESS_LEVELS = [0, 1, 2];

export type DrawStyle = Required<Pick<Style, "stroke" | "fill" | "strokeWidth" | "roughness">>;

export type CameraState = { scrollX: number; scrollY: number; zoom: number };

/** What the React UI needs to know; the engine pushes a fresh snapshot on change. */
export type UiState = {
    tool: Tool;
    toolLocked: boolean;
    zoom: number;
    selectionCount: number;
    canUndo: boolean;
    canRedo: boolean;
    style: DrawStyle;
    elementCount: number;
    hasGhost: boolean;
    /** Types of the selected shapes, so the style panel can hide options that do not apply. */
    selectionTypes: Shape["type"][];
};

export type TextEditRequest = {
    /** Set when editing an existing text element. */
    cid?: string;
    /** Top-left of the text box on screen, in CSS pixels relative to the canvas. */
    screenX: number;
    screenY: number;
    /** Top-left of the text box in board coordinates. */
    worldX: number;
    worldY: number;
    text: string;
    fontSize: number;
    color: string;
    zoom: number;
    align: "left" | "center";
};

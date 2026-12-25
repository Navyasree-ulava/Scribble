import type { RoughCanvas } from "roughjs/bin/canvas";
import {
    BASELINE,
    HANDLES,
    boundsContain,
    boundsIntersect,
    boundsOf,
    constrainSquare,
    dragHandle,
    fontSizeOf,
    handlePoint,
    hitTest,
    rectFromPoints,
    resizeShape,
    setEndpoint,
    setTextMeasurer,
    simplifyPoints,
    snapAngle,
    translate,
    unionBounds,
    type HandleName,
} from "./geometry";
import { getExistingShapes } from "./http";
import { createRoughCanvas, drawShape, fontFamily } from "./render";
import {
    DEFAULT_FONT_SIZE,
    DEFAULT_STYLE,
    type Bounds,
    type DrawStyle,
    type El,
    type LineShape,
    type Pt,
    type Shape,
    type TextEditRequest,
    type Tool,
    type UiState,
} from "./types";

export type { Shape } from "./types";

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
const HANDLE_SIZE = 8; // screen pixels
const SELECTION_PAD = 4; // screen pixels
const HIT_TOLERANCE = 6; // screen pixels
const HISTORY_LIMIT = 200;
const SELECTION_COLOR = "#6965db";

/** One undoable step. Each shape change is stored whole, so undo is just "put it back". */
type Op = {
    adds: { cid: string; shape: Shape }[];
    removes: { cid: string; shape: Shape }[];
    updates: { cid: string; before: Shape; after: Shape }[];
};

type Mode =
    | { kind: "idle" }
    | { kind: "pan"; startX: number; startY: number; scrollX: number; scrollY: number }
    | { kind: "draw"; tool: Tool; start: Pt; seed: number; draft: Shape | null }
    | { kind: "move"; start: Pt; origins: Map<string, Shape>; moved: boolean }
    | { kind: "resize"; handle: HandleName; bounds: Bounds; cid: string; origin: Shape }
    | { kind: "endpoint"; which: "start" | "end"; cid: string; origin: LineShape }
    | { kind: "marquee"; start: Pt; current: Pt; base: Set<string> }
    | { kind: "erase"; hit: Set<string> }
    | { kind: "text"; at: Pt };

export type Callbacks = {
    /** Anything the React UI shows (tool, zoom, selection, history) changed. */
    onChange: () => void;
    /** Open (or close, with null) the text editor overlay. */
    onTextEdit: (request: TextEditRequest | null) => void;
    /** Something the user should hear about, such as the server rejecting a shape. */
    onNotice: (message: string) => void;
};

const randomSeed = () => Math.floor(Math.random() * 2_147_483_646) + 1;
const newCid = () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export class Game {
    private ctx: CanvasRenderingContext2D;
    private rc: RoughCanvas;
    private dpr = 1;
    private resizeObserver: ResizeObserver;

    // ---- scene ----
    private elements: El[] = [];
    private selection = new Set<string>();
    private ghost: Shape[] = [];
    private ghostReplaces = new Set<string>();
    private hiddenCid: string | null = null;
    private clipboard: Shape[] = [];

    // ---- camera ----
    private scrollX = 0;
    private scrollY = 0;
    private zoom = 1;

    // ---- interaction ----
    private tool: Tool = "select";
    private toolLocked = false;
    private style: DrawStyle = { ...DEFAULT_STYLE };
    private mode: Mode = { kind: "idle" };
    private spaceDown = false;
    private editing = false;
    private hoverCursor = "";

    // ---- history ----
    private undoStack: Op[] = [];
    private redoStack: Op[] = [];

    // ---- network ----
    private socket: WebSocket | null = null;
    /** Tells this canvas apart from other tabs, including other tabs of the same user. */
    private readonly instanceId = newCid();
    private pendingDeleteCids = new Set<string>();
    private pendingDeleteIds = new Set<number>();

    // ---- rendering ----
    private frame = 0;
    private destroyed = false;

    constructor(
        private canvas: HTMLCanvasElement,
        private roomId: string,
        private cb: Callbacks,
    ) {
        this.ctx = canvas.getContext("2d")!;
        this.rc = createRoughCanvas(canvas);
        this.restoreCamera();

        setTextMeasurer((text, fontSize) => {
            this.ctx.font = `${fontSize}px ${fontFamily()}`;
            return this.ctx.measureText(text).width;
        });

        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(canvas);
        this.resize();

        canvas.addEventListener("pointerdown", this.onPointerDown);
        canvas.addEventListener("pointermove", this.onPointerMove);
        canvas.addEventListener("pointerup", this.onPointerUp);
        canvas.addEventListener("pointercancel", this.onPointerUp);
        canvas.addEventListener("dblclick", this.onDoubleClick);
        canvas.addEventListener("wheel", this.onWheel, { passive: false });
        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("keyup", this.onKeyUp);
        window.addEventListener("blur", this.onBlur);

        // The hand-drawn font loads asynchronously; text must be measured and
        // drawn again once it is ready or it would stay in the fallback font.
        document.fonts?.ready.then(() => this.requestRender());
    }

    destroy() {
        this.destroyed = true;
        cancelAnimationFrame(this.frame);
        this.resizeObserver.disconnect();
        this.canvas.removeEventListener("pointerdown", this.onPointerDown);
        this.canvas.removeEventListener("pointermove", this.onPointerMove);
        this.canvas.removeEventListener("pointerup", this.onPointerUp);
        this.canvas.removeEventListener("pointercancel", this.onPointerUp);
        this.canvas.removeEventListener("dblclick", this.onDoubleClick);
        this.canvas.removeEventListener("wheel", this.onWheel);
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
        window.removeEventListener("blur", this.onBlur);
        if (this.socket) this.socket.onmessage = null;
    }

    // =======================================================================
    // Network
    // =======================================================================

    /** Called with an open socket, on first connect and again after every reconnect. */
    async attachSocket(socket: WebSocket) {
        if (this.socket && this.socket !== socket) this.socket.onmessage = null;
        this.socket = socket;
        socket.onmessage = (event) => this.onSocketMessage(event);

        // Anything not yet confirmed has to be sent again on the new connection.
        for (const el of this.elements) if (el.id === undefined) el.sent = false;

        this.send({ type: "join", roomId: Number(this.roomId) });
        await this.reload();
        this.flush();
    }

    private get socketOpen() {
        return this.socket?.readyState === WebSocket.OPEN;
    }

    private send(payload: object): boolean {
        if (!this.socketOpen) return false;
        this.socket!.send(JSON.stringify(payload));
        return true;
    }

    private sendAdd(el: El) {
        el.sent = this.send({
            type: "chat",
            roomId: Number(this.roomId),
            message: JSON.stringify({ shape: el.shape }),
            clientId: el.cid,
        });
    }

    private sendUpdate(el: El) {
        if (el.id === undefined) {
            el.dirty = true; // sent as soon as the server confirms the shape
            return;
        }
        el.dirty = !this.send({
            type: "update",
            roomId: Number(this.roomId),
            id: el.id,
            message: JSON.stringify({ shape: el.shape }),
            clientId: this.instanceId,
        });
    }

    private sendDelete(el: El) {
        if (el.id !== undefined) {
            if (!this.send({ type: "delete", roomId: Number(this.roomId), id: el.id })) {
                this.pendingDeleteIds.add(el.id);
            }
        } else if (el.sent) {
            // Saved on the server but not confirmed yet. Delete it when it is.
            this.pendingDeleteCids.add(el.cid);
        }
    }

    /** Send whatever piled up while offline. */
    private flush() {
        for (const id of [...this.pendingDeleteIds]) {
            if (this.send({ type: "delete", roomId: Number(this.roomId), id })) this.pendingDeleteIds.delete(id);
        }
        for (const el of this.elements) {
            if (el.id === undefined && !el.sent) this.sendAdd(el);
            else if (el.dirty) this.sendUpdate(el);
        }
    }

    /** Merge the server's copy of the board into ours without losing unsent work. */
    private async reload() {
        let stored;
        try {
            stored = await getExistingShapes(this.roomId);
        } catch {
            this.cb.onNotice("Could not load the board. Check your connection.");
            return;
        }
        if (this.destroyed) return;

        const byId = new Map(this.elements.filter((e) => e.id !== undefined).map((e) => [e.id!, e]));
        const next: El[] = [];

        for (const { id, shape } of stored) {
            const existing = byId.get(id);
            if (existing) {
                if (!existing.dirty) existing.shape = shape;
                next.push(existing);
            } else {
                next.push({ cid: `s${id}`, id, shape, sent: true });
            }
        }
        // Keep shapes the server has not seen yet; shapes deleted elsewhere drop out.
        for (const el of this.elements) if (el.id === undefined) next.push(el);

        this.elements = next;
        this.selection = new Set([...this.selection].filter((cid) => next.some((e) => e.cid === cid)));
        this.requestRender();
        this.emit();
    }

    private onSocketMessage(event: MessageEvent) {
        let msg: {
            type: string; id?: number; message?: string; userId?: string; clientId?: string;
        };
        try {
            msg = JSON.parse(event.data);
        } catch {
            return;
        }
        const parse = (): Shape | null => {
            try {
                return JSON.parse(msg.message ?? "")?.shape ?? null;
            } catch {
                return null;
            }
        };

        if (msg.type === "chat" && msg.id !== undefined) {
            const shape = parse();
            if (!shape) return;
            const mine = msg.clientId ? this.elements.find((e) => e.cid === msg.clientId) : undefined;
            if (mine) {
                // Our own shape came back: it is already on screen, so just
                // learn its database id. This is why drawing no longer blinks.
                mine.id = msg.id;
                mine.sent = true;
                if (this.pendingDeleteCids.delete(mine.cid)) {
                    this.sendDelete(mine);
                } else if (mine.dirty) {
                    this.sendUpdate(mine);
                }
                return;
            }
            if (this.elements.some((e) => e.id === msg.id)) return;
            if (msg.clientId && this.pendingDeleteCids.has(msg.clientId)) return;
            this.elements.push({ cid: msg.clientId || `s${msg.id}`, id: msg.id, shape, sent: true });
        } else if (msg.type === "update" && msg.id !== undefined) {
            // Our own updates echo back; applying them could undo newer local edits.
            if (msg.clientId && msg.clientId === this.instanceId) return;
            const shape = parse();
            const el = this.elements.find((e) => e.id === msg.id);
            if (shape && el) el.shape = shape;
        } else if (msg.type === "delete" && msg.id !== undefined) {
            const el = this.elements.find((e) => e.id === msg.id);
            if (el) {
                this.elements = this.elements.filter((e) => e !== el);
                this.selection.delete(el.cid);
            }
        } else if (msg.type === "error") {
            this.cb.onNotice(msg.message || "The server rejected a change.");
            return;
        } else {
            return;
        }
        this.requestRender();
        this.emit();
    }

    // =======================================================================
    // Scene mutation (the only places that change `elements`)
    // =======================================================================

    private find(cid: string) {
        return this.elements.find((e) => e.cid === cid);
    }

    private addEl(cid: string, shape: Shape) {
        if (this.find(cid)) return;
        const el: El = { cid, shape };
        this.elements.push(el);
        this.sendAdd(el);
    }

    private removeEl(cid: string) {
        const el = this.find(cid);
        if (!el) return;
        this.elements = this.elements.filter((e) => e !== el);
        this.selection.delete(cid);
        this.sendDelete(el);
    }

    private updateEl(cid: string, shape: Shape) {
        const el = this.find(cid);
        if (!el) return;
        el.shape = shape;
        this.sendUpdate(el);
    }

    private applyForward(op: Op) {
        for (const r of op.removes) this.removeEl(r.cid);
        for (const a of op.adds) this.addEl(a.cid, a.shape);
        for (const u of op.updates) this.updateEl(u.cid, u.after);
    }

    private applyBackward(op: Op) {
        for (const a of op.adds) this.removeEl(a.cid);
        for (const r of op.removes) this.addEl(r.cid, r.shape);
        for (const u of op.updates) this.updateEl(u.cid, u.before);
    }

    private pushHistory(op: Op) {
        this.undoStack.push(op);
        if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
        this.redoStack = [];
    }

    /** Apply a change and make it undoable. */
    private commit(op: Op) {
        this.applyForward(op);
        this.pushHistory(op);
        this.requestRender();
        this.emit();
    }

    undo() {
        const op = this.undoStack.pop();
        if (!op) return;
        this.applyBackward(op);
        this.redoStack.push(op);
        this.requestRender();
        this.emit();
    }

    redo() {
        const op = this.redoStack.pop();
        if (!op) return;
        this.applyForward(op);
        this.undoStack.push(op);
        this.requestRender();
        this.emit();
    }

    // =======================================================================
    // Public API for the React shell
    // =======================================================================

    getUi(): UiState {
        return {
            tool: this.tool,
            toolLocked: this.toolLocked,
            zoom: this.zoom,
            selectionCount: this.selection.size,
            canUndo: this.undoStack.length > 0,
            canRedo: this.redoStack.length > 0,
            style: this.displayStyle(),
            elementCount: this.elements.length,
            hasGhost: this.ghost.length > 0,
            selectionTypes: [...this.selection].map((cid) => this.find(cid)?.shape.type).filter((t): t is Shape["type"] => !!t),
        };
    }

    private displayStyle(): DrawStyle {
        const first = [...this.selection].map((cid) => this.find(cid)).find(Boolean);
        if (!first) return this.style;
        const s = first.shape;
        return {
            stroke: s.stroke ?? DEFAULT_STYLE.stroke,
            fill: s.fill ?? DEFAULT_STYLE.fill,
            strokeWidth: s.strokeWidth ?? DEFAULT_STYLE.strokeWidth,
            roughness: s.roughness ?? DEFAULT_STYLE.roughness,
        };
    }

    setTool(tool: Tool) {
        this.tool = tool;
        if (tool !== "select") this.selection.clear();
        this.mode = { kind: "idle" };
        this.updateCursor();
        this.requestRender();
        this.emit();
    }

    toggleToolLock() {
        this.toolLocked = !this.toolLocked;
        this.emit();
    }

    setStyle(patch: Partial<DrawStyle>) {
        this.style = { ...this.style, ...patch };
        if (this.selection.size > 0) {
            const updates: Op["updates"] = [];
            for (const cid of this.selection) {
                const el = this.find(cid);
                if (!el) continue;
                updates.push({ cid, before: el.shape, after: { ...el.shape, ...patch } as Shape });
            }
            if (updates.length) this.commit({ adds: [], removes: [], updates });
        }
        this.emit();
    }

    deleteSelection() {
        const removes = [...this.selection]
            .map((cid) => this.find(cid))
            .filter((e): e is El => !!e)
            .map((e) => ({ cid: e.cid, shape: e.shape }));
        if (removes.length === 0) return;
        this.commit({ adds: [], removes, updates: [] });
    }

    selectAll() {
        this.selection = new Set(this.elements.map((e) => e.cid));
        this.tool = "select";
        this.requestRender();
        this.emit();
    }

    duplicateSelection() {
        this.pasteShapes(this.selectedShapes(), 20);
    }

    copySelection() {
        this.clipboard = this.selectedShapes();
    }

    paste() {
        this.pasteShapes(this.clipboard, 20);
    }

    private selectedShapes(): Shape[] {
        return [...this.selection].map((cid) => this.find(cid)?.shape).filter((s): s is Shape => !!s);
    }

    private pasteShapes(shapes: Shape[], offset: number) {
        if (shapes.length === 0) return;
        const adds = shapes.map((s) => ({ cid: newCid(), shape: { ...translate(s, offset, offset), seed: randomSeed() } as Shape }));
        this.commit({ adds, removes: [], updates: [] });
        this.selection = new Set(adds.map((a) => a.cid));
        this.tool = "select";
        this.requestRender();
        this.emit();
    }

    nudgeSelection(dx: number, dy: number) {
        const updates: Op["updates"] = [];
        for (const cid of this.selection) {
            const el = this.find(cid);
            if (el) updates.push({ cid, before: el.shape, after: translate(el.shape, dx, dy) });
        }
        if (updates.length) this.commit({ adds: [], removes: [], updates });
    }

    // ---- camera ----

    zoomBy(factor: number) {
        this.zoomAt({ x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2 }, this.zoom * factor);
    }

    resetZoom() {
        this.zoomAt({ x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2 }, 1);
    }

    zoomToFit() {
        const all = unionBounds(this.elements.map((e) => boundsOf(e.shape)));
        if (!all) return this.resetZoom();
        const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
        const pad = 80;
        const zoom = Math.min(
            Math.max(MIN_ZOOM, Math.min((w - pad * 2) / Math.max(all.width, 1), (h - pad * 2) / Math.max(all.height, 1))),
            1.5,
        );
        this.zoom = zoom;
        this.scrollX = all.x + all.width / 2 - w / 2 / zoom;
        this.scrollY = all.y + all.height / 2 - h / 2 / zoom;
        this.cameraChanged();
    }

    private zoomAt(screen: Pt, nextZoom: number) {
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
        const world = this.toWorld(screen);
        this.zoom = zoom;
        // Keep the point under the cursor fixed while the scale changes.
        this.scrollX = world.x - screen.x / zoom;
        this.scrollY = world.y - screen.y / zoom;
        this.cameraChanged();
    }

    private cameraChanged() {
        this.saveCamera();
        this.requestRender();
        this.emit();
    }

    private cameraKey() {
        return `scribble-camera-${this.roomId}`;
    }

    private saveCamera() {
        try {
            sessionStorage.setItem(this.cameraKey(), JSON.stringify({ x: this.scrollX, y: this.scrollY, z: this.zoom }));
        } catch { /* storage can be unavailable (private mode); the camera just is not remembered */ }
    }

    private restoreCamera() {
        try {
            const raw = sessionStorage.getItem(this.cameraKey());
            if (!raw) return;
            const c = JSON.parse(raw);
            if ([c.x, c.y, c.z].every(Number.isFinite)) {
                this.scrollX = c.x; this.scrollY = c.y;
                this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.z));
            }
        } catch { /* ignore a corrupt saved camera */ }
    }

    /** The part of the board currently on screen, in board coordinates. */
    getVisibleRect(): Bounds {
        return {
            x: this.scrollX,
            y: this.scrollY,
            width: this.canvas.clientWidth / this.zoom,
            height: this.canvas.clientHeight / this.zoom,
        };
    }

    // ---- AI preview ----

    /** Show proposed shapes as a dashed preview, optionally dimming shapes they would replace. */
    setGhost(shapes: Shape[], replaceIds: number[] = []) {
        this.ghost = shapes;
        const ids = new Set(replaceIds);
        this.ghostReplaces = new Set(this.elements.filter((e) => e.id !== undefined && ids.has(e.id)).map((e) => e.cid));
        this.revealBounds(unionBounds(shapes.map((shape) => boundsOf(shape))));
        this.requestRender();
        this.emit();
    }

    /** Zoom out and centre on an area if any of it is off screen. */
    private revealBounds(area: Bounds | null) {
        if (!area || boundsContain(this.getVisibleRect(), area)) return;
        const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
        const pad = 80;
        this.zoom = Math.max(MIN_ZOOM, Math.min(this.zoom, (w - pad * 2) / Math.max(area.width, 1), (h - pad * 2) / Math.max(area.height, 1)));
        this.scrollX = area.x + area.width / 2 - w / 2 / this.zoom;
        this.scrollY = area.y + area.height / 2 - h / 2 / this.zoom;
        this.cameraChanged();
    }

    previewReplacements(replacements: { replaces: number; shape: Shape }[]) {
        this.setGhost(replacements.map((r) => r.shape), replacements.map((r) => r.replaces));
    }

    discardGhost() {
        this.setGhost([]);
    }

    /** Make the preview real. One undo step covers the whole AI change. */
    acceptGhost() {
        const adds = this.ghost.map((shape) => ({ cid: newCid(), shape: { ...shape, seed: randomSeed() } as Shape }));
        const removes = [...this.ghostReplaces]
            .map((cid) => this.find(cid))
            .filter((e): e is El => !!e)
            .map((e) => ({ cid: e.cid, shape: e.shape }));
        this.ghost = [];
        this.ghostReplaces = new Set();
        this.commit({ adds, removes, updates: [] });
        this.selection = new Set(adds.map((a) => a.cid));
        this.tool = "select";
        this.emit();
    }

    // ---- export ----

    async exportPng(dark: boolean): Promise<Blob | null> {
        const all = unionBounds(this.elements.map((e) => boundsOf(e.shape)));
        if (!all) return null;
        const pad = 32, scale = 2;
        const width = Math.ceil(all.width + pad * 2), height = Math.ceil(all.height + pad * 2);

        const layer = document.createElement("canvas");
        layer.width = width * scale;
        layer.height = height * scale;
        const lctx = layer.getContext("2d")!;
        lctx.fillStyle = "#ffffff";
        lctx.fillRect(0, 0, layer.width, layer.height);
        lctx.setTransform(scale, 0, 0, scale, (-all.x + pad) * scale, (-all.y + pad) * scale);
        const lrc = createRoughCanvas(layer);
        for (const el of this.elements) drawShape(lctx, lrc, el.shape);

        let out = layer;
        if (dark) {
            // Same trick as the live canvas: invert, then rotate hues back.
            out = document.createElement("canvas");
            out.width = layer.width;
            out.height = layer.height;
            const octx = out.getContext("2d")!;
            octx.filter = "invert(93%) hue-rotate(180deg)";
            octx.drawImage(layer, 0, 0);
        }
        return new Promise((resolve) => out.toBlob(resolve, "image/png"));
    }

    // =======================================================================
    // Text editing
    // =======================================================================

    private toScreen(p: Pt): Pt {
        return { x: (p.x - this.scrollX) * this.zoom, y: (p.y - this.scrollY) * this.zoom };
    }

    private toWorld(p: Pt): Pt {
        return { x: p.x / this.zoom + this.scrollX, y: p.y / this.zoom + this.scrollY };
    }

    private requestTextEdit(opts: { cid?: string; anchor: Pt; text: string; fontSize: number; color: string; align: "left" | "center" }) {
        this.editing = true;
        this.hiddenCid = opts.cid ?? null;
        const screen = this.toScreen(opts.anchor);
        this.cb.onTextEdit({
            cid: opts.cid,
            screenX: screen.x,
            screenY: screen.y,
            worldX: opts.anchor.x,
            worldY: opts.anchor.y,
            text: opts.text,
            fontSize: opts.fontSize,
            color: opts.color,
            zoom: this.zoom,
            align: opts.align,
        });
        this.requestRender();
    }

    private editExistingText(el: El) {
        if (el.shape.type !== "text") return;
        const b = boundsOf(el.shape);
        const align = el.shape.align ?? "left";
        this.requestTextEdit({
            cid: el.cid,
            anchor: { x: align === "center" ? el.shape.x : b.x, y: b.y },
            text: el.shape.text,
            fontSize: fontSizeOf(el.shape),
            color: el.shape.stroke ?? this.style.stroke,
            align,
        });
    }

    /** Called by the overlay when the user finishes (or abandons) typing. */
    finishTextEdit(request: TextEditRequest, value: string, cancel: boolean) {
        this.editing = false;
        this.hiddenCid = null;
        this.cb.onTextEdit(null);
        const text = value.replace(/\s+$/g, "");

        if (!cancel) {
            if (request.cid) {
                const el = this.find(request.cid);
                if (el && el.shape.type === "text") {
                    if (!text.trim()) {
                        this.commit({ adds: [], removes: [{ cid: el.cid, shape: el.shape }], updates: [] });
                    } else if (text !== el.shape.text) {
                        this.commit({ adds: [], removes: [], updates: [{ cid: el.cid, before: el.shape, after: { ...el.shape, text } }] });
                    }
                }
            } else if (text.trim()) {
                const shape: Shape = {
                    type: "text",
                    text,
                    x: request.worldX,
                    y: request.worldY + request.fontSize * BASELINE,
                    fontSize: request.fontSize,
                    align: request.align,
                    stroke: this.style.stroke,
                    seed: randomSeed(),
                };
                const cid = newCid();
                this.commit({ adds: [{ cid, shape }], removes: [], updates: [] });
                this.selection = new Set([cid]);
                if (!this.toolLocked) this.tool = "select";
            }
        }
        this.updateCursor();
        this.requestRender();
        this.emit();
    }

    // =======================================================================
    // Input
    // =======================================================================

    private screenPoint(e: { clientX: number; clientY: number }): Pt {
        const r = this.canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    private tol() {
        return HIT_TOLERANCE / this.zoom;
    }

    private topElementAt(p: Pt): El | undefined {
        for (let i = this.elements.length - 1; i >= 0; i--) {
            const el = this.elements[i]!;
            if (el.cid === this.hiddenCid) continue;
            if (hitTest(el.shape, p, this.tol())) return el;
        }
        return undefined;
    }

    private singleSelected(): El | undefined {
        if (this.selection.size !== 1) return undefined;
        return this.find([...this.selection][0]!);
    }

    private selectionBox(el: El): Bounds {
        const b = boundsOf(el.shape);
        const pad = SELECTION_PAD / this.zoom;
        return { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 };
    }

    private hitHandle(el: El, p: Pt): { kind: "resize"; handle: HandleName } | { kind: "endpoint"; which: "start" | "end" } | null {
        const r = (HANDLE_SIZE / this.zoom) * 1.2;
        const s = el.shape;
        if (s.type === "line" || s.type === "arrow") {
            if (Math.hypot(p.x - s.x1, p.y - s.y1) <= r) return { kind: "endpoint", which: "start" };
            if (Math.hypot(p.x - s.x2, p.y - s.y2) <= r) return { kind: "endpoint", which: "end" };
            return null;
        }
        const box = this.selectionBox(el);
        for (const h of HANDLES) {
            const hp = handlePoint(box, h);
            if (Math.abs(p.x - hp.x) <= r && Math.abs(p.y - hp.y) <= r) return { kind: "resize", handle: h };
        }
        return null;
    }

    private onPointerDown = (e: PointerEvent) => {
        if (this.editing) return; // the text box's blur handler finishes the edit first
        const sp = this.screenPoint(e);
        const p = this.toWorld(sp);
        this.canvas.setPointerCapture(e.pointerId);

        if (e.button === 1 || (e.button === 0 && (this.spaceDown || this.tool === "hand"))) {
            this.mode = { kind: "pan", startX: sp.x, startY: sp.y, scrollX: this.scrollX, scrollY: this.scrollY };
            this.updateCursor();
            return;
        }
        if (e.button !== 0) return;

        switch (this.tool) {
            case "select": {
                const single = this.singleSelected();
                if (single) {
                    const h = this.hitHandle(single, p);
                    if (h?.kind === "resize") {
                        this.mode = { kind: "resize", handle: h.handle, bounds: this.selectionBox(single), cid: single.cid, origin: single.shape };
                        return;
                    }
                    if (h?.kind === "endpoint") {
                        this.mode = { kind: "endpoint", which: h.which, cid: single.cid, origin: single.shape as LineShape };
                        return;
                    }
                }
                const hit = this.topElementAt(p);
                if (hit) {
                    if (e.shiftKey && this.selection.has(hit.cid)) {
                        this.selection.delete(hit.cid);
                        this.emitRender();
                        return;
                    }
                    if (e.shiftKey) this.selection.add(hit.cid);
                    else if (!this.selection.has(hit.cid)) this.selection = new Set([hit.cid]);
                    const origins = new Map<string, Shape>();
                    for (const cid of this.selection) {
                        const el = this.find(cid);
                        if (el) origins.set(cid, el.shape);
                    }
                    this.mode = { kind: "move", start: p, origins, moved: false };
                } else {
                    const base = e.shiftKey ? new Set(this.selection) : new Set<string>();
                    this.selection = new Set(base);
                    this.mode = { kind: "marquee", start: p, current: p, base };
                }
                this.emitRender();
                return;
            }
            case "text": {
                // The editor opens on pointer up. Opening it now would let the
                // browser's own mousedown focus change steal focus straight back
                // and close it again before anything could be typed.
                this.mode = { kind: "text", at: p };
                return;
            }
            case "eraser": {
                const hit = new Set<string>();
                this.eraseAt(p, hit);
                this.mode = { kind: "erase", hit };
                this.requestRender();
                return;
            }
            default: {
                this.selection.clear();
                const draw: Extract<Mode, { kind: "draw" }> = { kind: "draw", tool: this.tool, start: p, seed: randomSeed(), draft: null };
                if (this.tool === "pencil") {
                    draw.draft = { type: "pencil", points: [p, p], ...this.style, seed: draw.seed };
                }
                this.mode = draw;
                this.emitRender();
            }
        }
    };

    private onPointerMove = (e: PointerEvent) => {
        const sp = this.screenPoint(e);
        const p = this.toWorld(sp);
        const m = this.mode;

        switch (m.kind) {
            case "idle":
                this.updateHover(p);
                return;
            case "pan":
                this.scrollX = m.scrollX - (sp.x - m.startX) / this.zoom;
                this.scrollY = m.scrollY - (sp.y - m.startY) / this.zoom;
                this.cameraChanged();
                return;
            case "draw":
                m.draft = this.buildDraft(m, p, e.shiftKey);
                this.requestRender();
                return;
            case "move": {
                const dx = p.x - m.start.x, dy = p.y - m.start.y;
                if (!m.moved && Math.hypot(dx, dy) * this.zoom < 3) return; // a click, not a drag
                m.moved = true;
                for (const [cid, origin] of m.origins) {
                    const el = this.find(cid);
                    if (el) el.shape = translate(origin, dx, dy);
                }
                this.requestRender();
                return;
            }
            case "resize": {
                const el = this.find(m.cid);
                if (!el) return;
                const pad = SELECTION_PAD / this.zoom;
                // Handles sit on the padded box, so resize that box and then remove the padding.
                const padded = dragHandle(m.bounds, m.handle, p);
                const to = { x: padded.x + pad, y: padded.y + pad, width: Math.max(padded.width - pad * 2, 1), height: Math.max(padded.height - pad * 2, 1) };
                const from = { x: m.bounds.x + pad, y: m.bounds.y + pad, width: m.bounds.width - pad * 2, height: m.bounds.height - pad * 2 };
                el.shape = resizeShape(m.origin, from, to);
                this.requestRender();
                return;
            }
            case "endpoint": {
                const el = this.find(m.cid);
                if (!el) return;
                const fixed = m.which === "start" ? { x: m.origin.x2, y: m.origin.y2 } : { x: m.origin.x1, y: m.origin.y1 };
                el.shape = setEndpoint(m.origin, m.which, e.shiftKey ? snapAngle(fixed, p) : p);
                this.requestRender();
                return;
            }
            case "marquee": {
                m.current = p;
                const box = rectFromPoints(m.start, p);
                const inside = this.elements.filter((el) => boundsContain(box, boundsOf(el.shape))).map((el) => el.cid);
                this.selection = new Set([...m.base, ...inside]);
                this.requestRender();
                return;
            }
            case "erase":
                this.eraseAt(p, m.hit);
                this.requestRender();
                return;
        }
    };

    private onPointerUp = (e: PointerEvent) => {
        const m = this.mode;
        this.mode = { kind: "idle" };
        if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);

        switch (m.kind) {
            case "draw": {
                const shape = m.draft ? this.finishDraft(m.draft) : null;
                if (shape) {
                    const cid = newCid();
                    this.commit({ adds: [{ cid, shape }], removes: [], updates: [] });
                    if (m.tool !== "pencil") this.selection = new Set([cid]);
                    if (!this.toolLocked && m.tool !== "pencil") this.tool = "select";
                }
                break;
            }
            case "move": {
                if (!m.moved) break;
                const updates: Op["updates"] = [];
                for (const [cid, before] of m.origins) {
                    const el = this.find(cid);
                    if (el) updates.push({ cid, before, after: el.shape });
                }
                this.recordApplied({ adds: [], removes: [], updates });
                break;
            }
            case "resize":
            case "endpoint": {
                const el = this.find(m.cid);
                if (el && el.shape !== m.origin) {
                    this.recordApplied({ adds: [], removes: [], updates: [{ cid: m.cid, before: m.origin, after: el.shape }] });
                }
                break;
            }
            case "text": {
                const hit = this.topElementAt(m.at);
                if (hit?.shape.type === "text") this.editExistingText(hit);
                else this.requestTextEdit({ anchor: m.at, text: "", fontSize: DEFAULT_FONT_SIZE, color: this.style.stroke, align: "left" });
                break;
            }
            case "erase": {
                const removes = [...m.hit]
                    .map((cid) => this.find(cid))
                    .filter((el): el is El => !!el)
                    .map((el) => ({ cid: el.cid, shape: el.shape }));
                if (removes.length) this.commit({ adds: [], removes, updates: [] });
                break;
            }
            default:
                break;
        }
        this.updateCursor();
        this.requestRender();
        this.emit();
    };

    /** A change that is already on screen (drag, resize): send it and make it undoable. */
    private recordApplied(op: Op) {
        for (const u of op.updates) {
            const el = this.find(u.cid);
            if (el) this.sendUpdate(el);
        }
        this.pushHistory(op);
    }

    private eraseAt(p: Pt, hit: Set<string>) {
        for (const el of this.elements) {
            if (!hit.has(el.cid) && hitTest(el.shape, p, this.tol() * 1.3)) hit.add(el.cid);
        }
    }

    private onDoubleClick = (e: MouseEvent) => {
        if (this.editing || (this.tool !== "select" && this.tool !== "text")) return;
        const p = this.toWorld(this.screenPoint(e));
        const hit = this.topElementAt(p);
        if (hit?.shape.type === "text") {
            this.editExistingText(hit);
        } else if (hit && ["rect", "diamond", "ellipse", "circle"].includes(hit.shape.type)) {
            // A label in the middle of the shape, like double clicking a box in Excalidraw.
            const b = boundsOf(hit.shape);
            this.requestTextEdit({
                anchor: { x: b.x + b.width / 2, y: b.y + b.height / 2 - DEFAULT_FONT_SIZE * 0.6 },
                text: "", fontSize: DEFAULT_FONT_SIZE, color: this.style.stroke, align: "center",
            });
        } else if (!hit) {
            this.requestTextEdit({ anchor: p, text: "", fontSize: DEFAULT_FONT_SIZE, color: this.style.stroke, align: "left" });
        }
    };

    private onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const sp = this.screenPoint(e);
        if (e.ctrlKey || e.metaKey) {
            // Trackpad pinch arrives as ctrl+wheel as well.
            this.zoomAt(sp, this.zoom * Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.0025));
        } else {
            this.scrollX += (e.shiftKey ? e.deltaY : e.deltaX) / this.zoom;
            this.scrollY += (e.shiftKey ? 0 : e.deltaY) / this.zoom;
            this.cameraChanged();
        }
    };

    private onBlur = () => {
        this.spaceDown = false;
        this.updateCursor();
    };

    private onKeyUp = (e: KeyboardEvent) => {
        if (e.code === "Space") {
            this.spaceDown = false;
            this.updateCursor();
        }
    };

    private onKeyDown = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement | null;
        if (target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)) return;
        if (this.editing) return;

        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();

        if (e.code === "Space") {
            e.preventDefault();
            if (!this.spaceDown) { this.spaceDown = true; this.updateCursor(); }
            return;
        }
        if (mod) {
            if (key === "z") { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
            else if (key === "y") { e.preventDefault(); this.redo(); }
            else if (key === "a") { e.preventDefault(); this.selectAll(); }
            else if (key === "d") { e.preventDefault(); this.duplicateSelection(); }
            else if (key === "c") { this.copySelection(); }
            else if (key === "v") { e.preventDefault(); this.paste(); }
            else if (key === "0") { e.preventDefault(); this.resetZoom(); }
            else if (key === "=" || key === "+") { e.preventDefault(); this.zoomBy(1.2); }
            else if (key === "-") { e.preventDefault(); this.zoomBy(1 / 1.2); }
            return;
        }

        if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); this.deleteSelection(); return; }
        if (e.key === "Escape") {
            if (this.ghost.length) return; // the AI panel owns Escape while previewing
            this.selection.clear();
            this.setTool("select");
            return;
        }
        if (e.key.startsWith("Arrow") && this.selection.size) {
            e.preventDefault();
            const step = e.shiftKey ? 10 : 1;
            this.nudgeSelection(
                e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
                e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0,
            );
            return;
        }
        if (e.shiftKey && e.key === "!") { this.zoomToFit(); return; }
        if (key === "+" || key === "=") { this.zoomBy(1.2); return; }
        if (key === "-") { this.zoomBy(1 / 1.2); return; }

        const tools: Record<string, Tool> = {
            v: "select", "1": "select", h: "hand", r: "rect", "2": "rect", d: "diamond", "3": "diamond",
            o: "ellipse", "4": "ellipse", a: "arrow", "5": "arrow", l: "line", "6": "line",
            p: "pencil", "7": "pencil", t: "text", "8": "text", e: "eraser", "0": "eraser",
        };
        if (key === "q") { this.toggleToolLock(); return; }
        const tool = tools[key];
        if (tool) { e.preventDefault(); this.setTool(tool); }
    };

    // ---- drawing helpers ----

    private buildDraft(m: Extract<Mode, { kind: "draw" }>, p: Pt, shift: boolean): Shape | null {
        const style = { ...this.style, seed: m.seed };
        const s = m.start;
        switch (m.tool) {
            case "rect":
            case "diamond":
            case "ellipse": {
                const end = shift ? constrainSquare(s, p) : p;
                return { type: m.tool, x: s.x, y: s.y, width: end.x - s.x, height: end.y - s.y, ...style };
            }
            case "line":
            case "arrow": {
                const end = shift ? snapAngle(s, p) : p;
                return { type: m.tool, x1: s.x, y1: s.y, x2: end.x, y2: end.y, ...style, fill: "transparent" };
            }
            case "pencil": {
                const pts = m.draft?.type === "pencil" ? m.draft.points : [s];
                const last = pts[pts.length - 1]!;
                if (Math.hypot(p.x - last.x, p.y - last.y) * this.zoom < 1.5) return m.draft;
                return { type: "pencil", points: [...pts, p], ...style, fill: "transparent" };
            }
            default:
                return null;
        }
    }

    /** Normalise a finished draft, or return null if it was just a click. */
    private finishDraft(draft: Shape): Shape | null {
        switch (draft.type) {
            case "rect":
            case "diamond":
            case "ellipse": {
                const b = boundsOf(draft);
                if (b.width < 3 && b.height < 3) return null;
                return { ...draft, x: b.x, y: b.y, width: b.width, height: b.height };
            }
            case "line":
            case "arrow":
                return Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) * this.zoom < 4 ? null : draft;
            case "pencil": {
                const points = simplifyPoints(draft.points, 1 / this.zoom);
                return points.length < 2 ? null : { ...draft, points: points.slice(0, 5000) };
            }
            default:
                return draft;
        }
    }

    // ---- cursor ----

    private updateHover(p: Pt) {
        if (this.tool !== "select") return;
        let cursor = "default";
        const single = this.singleSelected();
        const h = single ? this.hitHandle(single, p) : null;
        if (h?.kind === "resize") {
            cursor = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" }[h.handle];
        } else if (h?.kind === "endpoint") {
            cursor = "crosshair";
        } else if (this.topElementAt(p)) {
            cursor = "move";
        }
        if (cursor !== this.hoverCursor) {
            this.hoverCursor = cursor;
            this.canvas.style.cursor = cursor;
        }
    }

    private updateCursor() {
        this.hoverCursor = "";
        let cursor = "default";
        if (this.mode.kind === "pan") cursor = "grabbing";
        else if (this.spaceDown || this.tool === "hand") cursor = "grab";
        else if (this.tool === "text") cursor = "text";
        else if (this.tool === "eraser") cursor = "cell";
        else if (this.tool !== "select") cursor = "crosshair";
        this.canvas.style.cursor = cursor;
    }

    // =======================================================================
    // Rendering
    // =======================================================================

    private emit() {
        this.cb.onChange();
    }

    private emitRender() {
        this.requestRender();
        this.emit();
    }

    private resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
        if (w === 0 || h === 0) return;
        this.dpr = dpr;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.requestRender();
        this.emit();
    }

    /**
     * Drawing is batched into one animation frame per screen refresh. Nothing
     * else ever clears the canvas, so there is no moment where it shows blank
     * or half drawn, which is what made shapes flicker before.
     */
    requestRender() {
        if (this.frame || this.destroyed) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            this.draw();
        });
    }

    private draw() {
        const { ctx, canvas, zoom, dpr } = this;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const k = zoom * dpr;
        ctx.setTransform(k, 0, 0, k, -this.scrollX * k, -this.scrollY * k);

        const view = this.getVisibleRect();
        const margin = 40 / zoom;
        const visible: Bounds = { x: view.x - margin, y: view.y - margin, width: view.width + margin * 2, height: view.height + margin * 2 };

        const erasing = this.mode.kind === "erase" ? this.mode.hit : null;
        for (const el of this.elements) {
            if (el.cid === this.hiddenCid) continue;
            if (!boundsIntersect(boundsOf(el.shape), visible)) continue;
            const dim = this.ghostReplaces.has(el.cid) || erasing?.has(el.cid);
            drawShape(ctx, this.rc, el.shape, dim ? "dim" : "normal");
        }

        if (this.mode.kind === "draw" && this.mode.draft) drawShape(ctx, this.rc, this.mode.draft);
        for (const shape of this.ghost) drawShape(ctx, this.rc, shape, "ghost");

        if (this.selection.size > 0) this.drawSelection();
        if (this.mode.kind === "marquee") this.drawMarquee(this.mode);
    }

    private drawSelection() {
        const { ctx, zoom } = this;
        const els = [...this.selection].map((cid) => this.find(cid)).filter((e): e is El => !!e && e.cid !== this.hiddenCid);
        if (els.length === 0) return;

        ctx.save();
        ctx.strokeStyle = SELECTION_COLOR;
        ctx.fillStyle = "#ffffff";
        ctx.lineWidth = 1 / zoom;
        const handle = HANDLE_SIZE / zoom;

        if (els.length === 1) {
            const el = els[0]!;
            const s = el.shape;
            if (s.type === "line" || s.type === "arrow") {
                for (const pt of [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }]) {
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, handle / 2 + 1 / zoom, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.stroke();
                }
            } else {
                const box = this.selectionBox(el);
                ctx.strokeRect(box.x, box.y, box.width, box.height);
                for (const h of HANDLES) {
                    const hp = handlePoint(box, h);
                    ctx.fillRect(hp.x - handle / 2, hp.y - handle / 2, handle, handle);
                    ctx.strokeRect(hp.x - handle / 2, hp.y - handle / 2, handle, handle);
                }
            }
        } else {
            for (const el of els) {
                const b = boundsOf(el.shape);
                ctx.strokeRect(b.x, b.y, b.width, b.height);
            }
            const all = unionBounds(els.map((e) => boundsOf(e.shape)))!;
            const pad = SELECTION_PAD / zoom;
            ctx.setLineDash([6 / zoom, 4 / zoom]);
            ctx.strokeRect(all.x - pad, all.y - pad, all.width + pad * 2, all.height + pad * 2);
        }
        ctx.restore();
    }

    private drawMarquee(m: Extract<Mode, { kind: "marquee" }>) {
        const { ctx, zoom } = this;
        const b = rectFromPoints(m.start, m.current);
        ctx.save();
        ctx.fillStyle = "rgba(105, 101, 219, 0.08)";
        ctx.strokeStyle = SELECTION_COLOR;
        ctx.lineWidth = 1 / zoom;
        ctx.fillRect(b.x, b.y, b.width, b.height);
        ctx.strokeRect(b.x, b.y, b.width, b.height);
        ctx.restore();
    }
}

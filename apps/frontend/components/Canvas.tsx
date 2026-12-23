"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import {
    ArrowLeft, ArrowRight, Check, Circle as EllipseIcon, Diamond, Download, Eraser, Hand, Keyboard,
    Lock, Maximize, Menu, Minus, MousePointer2, Moon, Pencil, Redo2, Square, Sun, Type, Undo2, Unlock, X, Share2,
} from "lucide-react";
import { Game } from "../draw/Game";
import { fontFamily } from "../draw/render";
import {
    FILL_COLORS, ROUGHNESS_LEVELS, STROKE_COLORS, STROKE_WIDTHS,
    type TextEditRequest, type Tool, type UiState,
} from "../draw/types";
import { useStorage, writeStorage } from "../lib/storage";
import { AiPanel } from "./AiPanel";

export type ConnectionStatus = "connecting" | "online" | "offline";

const TOOLS: { tool: Tool; label: string; key: string; icon: React.ReactNode }[] = [
    { tool: "hand", label: "Hand (pan)", key: "H", icon: <Hand className="w-[18px] h-[18px]" /> },
    { tool: "select", label: "Select", key: "V", icon: <MousePointer2 className="w-[18px] h-[18px]" /> },
    { tool: "rect", label: "Rectangle", key: "R", icon: <Square className="w-[18px] h-[18px]" /> },
    { tool: "diamond", label: "Diamond", key: "D", icon: <Diamond className="w-[18px] h-[18px]" /> },
    { tool: "ellipse", label: "Ellipse", key: "O", icon: <EllipseIcon className="w-[18px] h-[18px]" /> },
    { tool: "arrow", label: "Arrow", key: "A", icon: <ArrowRight className="w-[18px] h-[18px]" /> },
    { tool: "line", label: "Line", key: "L", icon: <Minus className="w-[18px] h-[18px]" /> },
    { tool: "pencil", label: "Draw", key: "P", icon: <Pencil className="w-[18px] h-[18px]" /> },
    { tool: "text", label: "Text", key: "T", icon: <Type className="w-[18px] h-[18px]" /> },
    { tool: "eraser", label: "Eraser", key: "E", icon: <Eraser className="w-[18px] h-[18px]" /> },
];

const SHORTCUTS: [string, string][] = [
    ["V or 1", "Select"], ["H", "Hand (pan)"], ["R or 2", "Rectangle"], ["D or 3", "Diamond"],
    ["O or 4", "Ellipse"], ["A or 5", "Arrow"], ["L or 6", "Line"], ["P or 7", "Draw"],
    ["T or 8", "Text"], ["E or 0", "Eraser"], ["Q", "Keep tool selected"],
    ["Space + drag", "Pan"], ["Scroll", "Pan"], ["Ctrl + scroll", "Zoom"], ["+ / -", "Zoom in / out"],
    ["Shift + 1", "Zoom to fit"], ["Ctrl + 0", "Reset zoom"],
    ["Ctrl + Z", "Undo"], ["Ctrl + Shift + Z", "Redo"], ["Ctrl + A", "Select all"],
    ["Ctrl + C / V", "Copy / paste"], ["Ctrl + D", "Duplicate"], ["Delete", "Delete selection"],
    ["Arrow keys", "Nudge selection"], ["Shift (drawing)", "Keep square / snap angle"],
    ["Double click", "Add or edit text"],
];

function useTheme() {
    const dark = useStorage("scribble-theme") === "dark";
    const toggle = () => writeStorage("scribble-theme", dark ? "light" : "dark");
    return [dark, toggle] as const;
}

export function Canvas({
    roomId,
    socket,
    status,
}: {
    roomId: string;
    socket: WebSocket;
    status: ConnectionStatus;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [game, setGame] = useState<Game | null>(null);
    const [ui, setUi] = useState<UiState | null>(null);
    const [textEdit, setTextEdit] = useState<TextEditRequest | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [helpOpen, setHelpOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const [dark, toggleDark] = useTheme();

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        let g: Game | null = null;
        g = new Game(canvas, roomId, {
            onChange: () => g && setUi(g.getUi()),
            onTextEdit: setTextEdit,
            onNotice: setNotice,
        });
        setGame(g);
        setUi(g.getUi());
        return () => {
            g?.destroy();
            setGame(null);
        };
    }, [roomId]);

    // Hand every (re)connected socket to the engine, which rejoins the room
    // and re-sends anything that was drawn while offline.
    useEffect(() => {
        if (game && status === "online") void game.attachSocket(socket);
    }, [game, socket, status]);

    useEffect(() => {
        if (!notice) return;
        const t = setTimeout(() => setNotice(null), 4500);
        return () => clearTimeout(t);
    }, [notice]);

    const exportPng = useCallback(async () => {
        const blob = await game?.exportPng(dark);
        if (!blob) {
            setNotice("Nothing to export yet. Draw something first.");
            return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `scribble-${roomId}.png`;
        a.click();
        URL.revokeObjectURL(url);
    }, [game, dark, roomId]);

    const share = async () => {
        try {
            await navigator.clipboard.writeText(window.location.href);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        } catch {
            setNotice("Could not copy the link. Copy it from the address bar instead.");
        }
    };

    const island = dark
        ? "bg-[#232329] border-[#3a3a42] text-slate-200 shadow-[0_2px_12px_rgba(0,0,0,0.5)]"
        : "bg-white border-[#e4e4ea] text-slate-700 shadow-[0_2px_10px_rgba(0,0,0,0.08)]";

    return (
        <div className="relative h-screen w-full overflow-hidden touch-none select-none" style={{ background: dark ? "#121212" : "#ffffff" }}>
            <canvas
                ref={canvasRef}
                className="absolute inset-0 w-full h-full block"
                // Excalidraw's dark mode: invert the light drawing and rotate the
                // hues back, so colours stay recognisable on the dark background.
                style={{ filter: dark ? "invert(93%) hue-rotate(180deg)" : undefined, touchAction: "none" }}
            />

            {game && ui && (
                <>
                    {/* Top left: menu */}
                    <div className="absolute top-3 left-3 z-30">
                        <button
                            onClick={() => setMenuOpen((o) => !o)}
                            aria-label="Menu"
                            className={`p-2.5 rounded-lg border ${island}`}
                        >
                            <Menu className="w-[18px] h-[18px]" />
                        </button>
                        {menuOpen && (
                            <div className={`mt-2 w-56 rounded-xl border p-1.5 text-sm ${island}`} onMouseLeave={() => setMenuOpen(false)}>
                                <MenuItem dark={dark} as="link" href="/dashboard" icon={<ArrowLeft className="w-4 h-4" />}>Back to my boards</MenuItem>
                                <MenuItem dark={dark} onClick={() => { void exportPng(); setMenuOpen(false); }} icon={<Download className="w-4 h-4" />}>Export as PNG</MenuItem>
                                <MenuItem dark={dark} onClick={() => { game.zoomToFit(); setMenuOpen(false); }} icon={<Maximize className="w-4 h-4" />}>Zoom to fit</MenuItem>
                                <MenuItem dark={dark} onClick={() => { toggleDark(); setMenuOpen(false); }} icon={dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}>{dark ? "Light mode" : "Dark mode"}</MenuItem>
                                <MenuItem dark={dark} onClick={() => { setHelpOpen(true); setMenuOpen(false); }} icon={<Keyboard className="w-4 h-4" />}>Keyboard shortcuts</MenuItem>
                            </div>
                        )}
                    </div>

                    {/* Top centre: tools */}
                    <div className={`absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-0.5 p-1 rounded-xl border ${island}`}>
                        <button
                            onClick={() => game.toggleToolLock()}
                            title="Keep selected tool active after drawing (Q)"
                            aria-pressed={ui.toolLocked}
                            className={`p-2 rounded-lg ${ui.toolLocked ? "bg-purple-500/20 text-purple-600" : dark ? "hover:bg-white/10" : "hover:bg-slate-100"}`}
                        >
                            {ui.toolLocked ? <Lock className="w-[18px] h-[18px]" /> : <Unlock className="w-[18px] h-[18px]" />}
                        </button>
                        <div className={`w-px h-6 mx-1 ${dark ? "bg-[#3a3a42]" : "bg-[#e4e4ea]"}`} />
                        {TOOLS.map((t) => (
                            <button
                                key={t.tool}
                                onClick={() => game.setTool(t.tool)}
                                title={`${t.label} (${t.key})`}
                                aria-label={t.label}
                                aria-pressed={ui.tool === t.tool}
                                className={`relative p-2 rounded-lg transition-colors ${
                                    ui.tool === t.tool
                                        ? "bg-purple-500 text-white"
                                        : dark ? "hover:bg-white/10" : "hover:bg-slate-100"
                                }`}
                            >
                                {t.icon}
                                <span className="absolute bottom-0 right-0.5 text-[8px] opacity-60">{t.key}</span>
                            </button>
                        ))}
                    </div>

                    {/* Top right: share */}
                    <div className="absolute top-3 right-3 z-30 flex items-center gap-2">
                        <button onClick={share} className={`px-3 py-2 rounded-lg border text-sm flex items-center gap-2 ${island}`}>
                            {copied ? <Check className="w-4 h-4 text-green-600" /> : <Share2 className="w-4 h-4" />}
                            {copied ? "Link copied" : "Share"}
                        </button>
                    </div>

                    {/* Left: style panel */}
                    <StylePanel game={game} ui={ui} dark={dark} island={island} />

                    {/* Bottom left: zoom and history */}
                    <div className="absolute bottom-4 left-3 z-20 flex items-center gap-2">
                        <div className={`flex items-center rounded-lg border ${island}`}>
                            <button onClick={() => game.zoomBy(1 / 1.2)} aria-label="Zoom out" className="p-2 rounded-l-lg hover:bg-slate-500/10"><Minus className="w-4 h-4" /></button>
                            <button onClick={() => game.resetZoom()} title="Reset zoom (Ctrl+0)" className="px-1 min-w-[52px] text-xs hover:bg-slate-500/10 py-2.5">{Math.round(ui.zoom * 100)}%</button>
                            <button onClick={() => game.zoomBy(1.2)} aria-label="Zoom in" className="p-2 rounded-r-lg hover:bg-slate-500/10"><span className="text-base leading-none px-0.5">+</span></button>
                        </div>
                        <div className={`flex items-center rounded-lg border ${island}`}>
                            <button onClick={() => game.undo()} disabled={!ui.canUndo} title="Undo (Ctrl+Z)" aria-label="Undo" className="p-2 rounded-l-lg hover:bg-slate-500/10 disabled:opacity-30"><Undo2 className="w-4 h-4" /></button>
                            <button onClick={() => game.redo()} disabled={!ui.canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo" className="p-2 rounded-r-lg hover:bg-slate-500/10 disabled:opacity-30"><Redo2 className="w-4 h-4" /></button>
                        </div>
                    </div>

                    <AiPanel game={game} roomId={Number(roomId)} dark={dark} hasGhost={ui.hasGhost} />

                    {ui.elementCount === 0 && !textEdit && !ui.hasGhost && (
                        <div className={`pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center ${dark ? "text-slate-500" : "text-slate-400"}`}>
                            <p className="text-3xl" style={{ fontFamily: fontFamily() }}>Pick a tool and start drawing</p>
                            <p className="text-sm">Or ask the AI below to sketch a diagram for you</p>
                        </div>
                    )}
                </>
            )}

            {textEdit && game && (
                <TextEditor
                    key={`${textEdit.cid ?? "new"}-${textEdit.worldX}-${textEdit.worldY}`}
                    request={textEdit}
                    dark={dark}
                    onFinish={(value, cancel) => game.finishTextEdit(textEdit, value, cancel)}
                />
            )}

            {status !== "online" && (
                <div role="status" className="absolute top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 text-sm shadow">
                    {status === "connecting" ? "Connecting to the board..." : "Connection lost. Reconnecting, your drawing is kept and will sync."}
                </div>
            )}

            {notice && (
                <div role="alert" className="absolute top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm shadow flex items-center gap-3">
                    {notice}
                    <button onClick={() => setNotice(null)} aria-label="Dismiss"><X className="w-3.5 h-3.5" /></button>
                </div>
            )}

            {helpOpen && (
                <div className="absolute inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setHelpOpen(false)}>
                    <div className={`max-w-xl w-full max-h-[80vh] overflow-auto rounded-2xl border p-6 ${island}`} onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-between mb-4">
                            <h2 className="text-lg font-semibold">Keyboard shortcuts</h2>
                            <button onClick={() => setHelpOpen(false)} aria-label="Close"><X className="w-5 h-5" /></button>
                        </div>
                        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
                            {SHORTCUTS.map(([k, v]) => (
                                <div key={k} className="contents">
                                    <dt className="font-mono text-xs bg-slate-500/15 rounded px-1.5 py-0.5 justify-self-start">{k}</dt>
                                    <dd>{v}</dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                </div>
            )}
        </div>
    );
}

function MenuItem({ children, icon, onClick, href, as, dark }: {
    children: React.ReactNode;
    icon: React.ReactNode;
    onClick?: () => void;
    href?: string;
    as?: "link";
    dark: boolean;
}) {
    const cls = `w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left ${dark ? "hover:bg-white/10" : "hover:bg-slate-100"}`;
    if (as === "link" && href) {
        return <Link href={href} className={cls}>{icon}{children}</Link>;
    }
    return <button onClick={onClick} className={cls}>{icon}{children}</button>;
}

// ---------------------------------------------------------------------------
// Style panel
// ---------------------------------------------------------------------------

function StylePanel({ game, ui, dark, island }: { game: Game; ui: UiState; dark: boolean; island: string }) {
    const BOX = ["rect", "diamond", "ellipse", "circle"];
    const types = ui.selectionTypes;
    const tool = ui.tool;
    const hasSelection = ui.selectionCount > 0;

    // Which controls make sense for what is selected (or about to be drawn).
    const kinds: string[] = hasSelection ? types : [tool];
    const drawing = hasSelection || ["rect", "diamond", "ellipse", "arrow", "line", "pencil", "text"].includes(tool);
    if (!drawing) return null;

    const onlyText = kinds.every((k) => k === "text");
    const canFill = kinds.some((k) => BOX.includes(k));
    const canRough = kinds.some((k) => k !== "text" && k !== "pencil");
    const swatch = (selected: boolean) => `w-7 h-7 rounded-md border-2 transition-transform hover:scale-110 ${selected ? "border-purple-500" : dark ? "border-[#3a3a42]" : "border-[#e4e4ea]"}`;
    const label = `text-[11px] font-medium mb-1.5 ${dark ? "text-slate-400" : "text-slate-500"}`;

    return (
        <div className={`absolute left-3 top-1/2 -translate-y-1/2 z-20 w-[190px] rounded-xl border p-3 space-y-4 ${island}`}>
            <div>
                <p className={label}>{onlyText ? "Text colour" : "Stroke"}</p>
                <div className="flex flex-wrap gap-1.5">
                    {STROKE_COLORS.map((c) => (
                        <button key={c} aria-label={`Stroke ${c}`} onClick={() => game.setStyle({ stroke: c })} className={swatch(ui.style.stroke === c)} style={{ background: c }} />
                    ))}
                </div>
            </div>

            {canFill && (
                <div>
                    <p className={label}>Background</p>
                    <div className="flex flex-wrap gap-1.5">
                        {FILL_COLORS.map((c) => (
                            <button
                                key={c}
                                aria-label={c === "transparent" ? "No background" : `Background ${c}`}
                                onClick={() => game.setStyle({ fill: c })}
                                className={swatch(ui.style.fill === c)}
                                style={c === "transparent"
                                    ? { backgroundImage: "linear-gradient(45deg,#ccc 25%,transparent 25%,transparent 75%,#ccc 75%),linear-gradient(45deg,#ccc 25%,#fff 25%,#fff 75%,#ccc 75%)", backgroundSize: "8px 8px", backgroundPosition: "0 0,4px 4px" }
                                    : { background: c }}
                            />
                        ))}
                    </div>
                </div>
            )}

            {!onlyText && (
                <div>
                    <p className={label}>Stroke width</p>
                    <div className="flex gap-1.5">
                        {STROKE_WIDTHS.map((w) => (
                            <button
                                key={w}
                                aria-label={`Width ${w}`}
                                onClick={() => game.setStyle({ strokeWidth: w })}
                                className={`flex-1 h-8 rounded-md border flex items-center justify-center ${ui.style.strokeWidth === w ? "bg-purple-500/15 border-purple-500" : dark ? "border-[#3a3a42] hover:bg-white/10" : "border-[#e4e4ea] hover:bg-slate-100"}`}
                            >
                                <span className="block w-5 rounded-full bg-current" style={{ height: w + 0.5 }} />
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {canRough && (
                <div>
                    <p className={label}>Sloppiness</p>
                    <div className="flex gap-1.5">
                        {ROUGHNESS_LEVELS.map((r, i) => (
                            <button
                                key={r}
                                aria-label={["Architect", "Artist", "Cartoonist"][i]}
                                title={["Architect", "Artist", "Cartoonist"][i]}
                                onClick={() => game.setStyle({ roughness: r })}
                                className={`flex-1 h-8 rounded-md border flex items-center justify-center ${ui.style.roughness === r ? "bg-purple-500/15 border-purple-500" : dark ? "border-[#3a3a42] hover:bg-white/10" : "border-[#e4e4ea] hover:bg-slate-100"}`}
                            >
                                <svg width="26" height="10" viewBox="0 0 26 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                                    <path d={["M2 5 L24 5", "M2 5 C8 3 14 7 24 5", "M2 6 C6 1 10 9 15 3 C18 0 21 8 24 4"][i]} />
                                </svg>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Inline text editor
// ---------------------------------------------------------------------------

function TextEditor({ request, dark, onFinish }: {
    request: TextEditRequest;
    dark: boolean;
    onFinish: (value: string, cancel: boolean) => void;
}) {
    const ref = useRef<HTMLTextAreaElement>(null);
    const ghost = useRef<HTMLSpanElement>(null);
    const [value, setValue] = useState(request.text);
    const done = useRef(false);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
    }, []);

    // Size the box to its text, using a hidden span set in the same font.
    useLayoutEffect(() => {
        const el = ref.current, span = ghost.current;
        if (!el || !span) return;
        el.style.width = `${Math.max(span.offsetWidth + 6, request.fontSize * request.zoom)}px`;
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
    }, [value, request.fontSize, request.zoom]);

    const finish = (cancel: boolean) => {
        if (done.current) return;
        done.current = true;
        onFinish(value, cancel);
    };

    const fontPx = request.fontSize * request.zoom;
    const font: React.CSSProperties = { fontFamily: fontFamily(), fontSize: fontPx, lineHeight: 1.25, whiteSpace: "pre" };

    return (
        <>
            <span ref={ghost} aria-hidden className="invisible absolute -z-10" style={font}>{value || " "}</span>
            <textarea
                ref={ref}
                value={value}
                rows={1}
                spellCheck={false}
                aria-label="Text"
                onChange={(e) => setValue(e.target.value)}
                onBlur={() => finish(false)}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") finish(true);
                    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) finish(false);
                }}
                className="absolute z-40 resize-none overflow-hidden bg-transparent outline outline-1 outline-dashed outline-purple-400 p-0 m-0 border-0"
                style={{
                    ...font,
                    left: request.screenX,
                    top: request.screenY,
                    color: dark ? "#e8e8e8" : request.color,
                    textAlign: request.align,
                    transform: request.align === "center" ? "translateX(-50%)" : undefined,
                }}
            />
        </>
    );
}

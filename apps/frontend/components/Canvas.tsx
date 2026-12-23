import { useEffect, useRef, useState } from "react";
import { IconButton } from "./IconButton";
import { Circle, Pencil, Square, LayoutGrid, Eraser, Type, Sparkles, Wand2, FileText, Lightbulb, Check, X, Loader2 } from "lucide-react";
import { Game } from "../draw/Game";
import { aiCleanup, aiErrorMessage, aiExplain, aiGenerate, aiSuggest, type Explanation } from "../draw/ai";

export type Tool = "circle" | "rect" | "pencil" | "eraser" | "text";

export function Canvas({
    roomId,
    socket
}: {
    socket: WebSocket;
    roomId: string;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [game, setGame] = useState<Game>();
    const [selectedTool, setSelectedTool] = useState<Tool>("pencil")

    useEffect(() => {
        game?.setTool(selectedTool);
    }, [selectedTool, game]);

    useEffect(() => {
        if (canvasRef.current) {
            const g = new Game(canvasRef.current, roomId, socket);
            setGame(g);

            return () => {
                g.destroy();
            }
        }
    }, [canvasRef, roomId, socket]);

    return (
        <div className="relative h-screen w-full overflow-hidden bg-slate-950">
            <canvas 
                ref={canvasRef} 
                width={typeof window !== "undefined" ? window.innerWidth : 0} 
                height={typeof window !== "undefined" ? window.innerHeight : 0}
                className="block"
            />
            <Topbar setSelectedTool={setSelectedTool} selectedTool={selectedTool} />
            {game && <AiPanel game={game} roomId={Number(roomId)} />}
        </div>
    );
}

function Topbar({selectedTool, setSelectedTool}: {
    selectedTool: Tool,
    setSelectedTool: (s: Tool) => void
}) {
    return (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50">
            <div className="flex items-center gap-1 p-1 bg-slate-900/30 backdrop-blur-lg border border-slate-800/40 rounded-lg shadow-xl">
                <div className="px-2 border-r border-slate-800/40 mr-0.5 hidden sm:flex items-center">
                   <div className="flex items-center gap-1.5 text-slate-500 group">
                        <LayoutGrid className="w-3 h-3 group-hover:text-purple-400 transition-colors" />
                        <span className="text-[9px] font-black uppercase tracking-[0.25em] select-none opacity-80">Scribble</span>
                   </div>
                </div>
                
                <IconButton 
                    onClick={() => setSelectedTool("pencil")}
                    activated={selectedTool === "pencil"}
                    icon={<Pencil className="w-3.5 h-3.5" />}
                />
                <IconButton 
                    onClick={() => setSelectedTool("rect")} 
                    activated={selectedTool === "rect"} 
                    icon={<Square className="w-3.5 h-3.5" />} 
                />
                <IconButton 
                    onClick={() => setSelectedTool("circle")} 
                    activated={selectedTool === "circle"} 
                    icon={<Circle className="w-3.5 h-3.5" />} 
                />
                <IconButton 
                    onClick={() => setSelectedTool("text")} 
                    activated={selectedTool === "text"} 
                    icon={<Type className="w-3.5 h-3.5" />} 
                />
                <div className="w-[1px] h-4 bg-slate-800/40 mx-0.5" />
                <IconButton 
                    onClick={() => setSelectedTool("eraser")} 
                    activated={selectedTool === "eraser"} 
                    icon={<Eraser className="w-3.5 h-3.5" />} 
                />
            </div>
        </div>
    );
}

type AiAction = "generate" | "suggest" | "cleanup" | "explain";

function AiPanel({ game, roomId }: { game: Game; roomId: number }) {
    const [prompt, setPrompt] = useState("");
    const [busy, setBusy] = useState<AiAction | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [previewing, setPreviewing] = useState(false);
    const [explanation, setExplanation] = useState<Explanation | null>(null);

    // Esc discards a pending preview.
    useEffect(() => {
        if (!previewing) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") discard();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [previewing, game]);

    function discard() {
        game.discardGhost();
        setPreviewing(false);
    }

    function accept() {
        game.acceptGhost();
        setPreviewing(false);
    }

    async function run(action: AiAction, fn: () => Promise<void>) {
        if (busy) return;
        setBusy(action);
        setError(null);
        setExplanation(null);
        try {
            await fn();
        } catch (e) {
            setError(aiErrorMessage(e));
        } finally {
            setBusy(null);
        }
    }

    const showShapes = (shapes: Parameters<Game["setGhost"]>[0]) => {
        if (shapes.length === 0) {
            setError("The AI had nothing to add. Try a more specific request.");
            return;
        }
        game.setGhost(shapes);
        setPreviewing(true);
    };

    const generate = () => {
        if (prompt.trim().length < 3) return;
        run("generate", async () => {
            const { shapes } = await aiGenerate(roomId, prompt.trim(), game.getViewport());
            showShapes(shapes);
        });
    };

    const suggest = () =>
        run("suggest", async () => {
            const { shapes } = await aiSuggest(roomId, game.getViewport());
            showShapes(shapes);
        });

    const cleanup = () =>
        run("cleanup", async () => {
            const { replacements } = await aiCleanup(roomId, game.getViewport());
            if (replacements.length === 0) {
                setError("No rough shapes found to clean up.");
                return;
            }
            game.previewReplacements(replacements);
            setPreviewing(true);
        });

    const explain = () =>
        run("explain", async () => {
            setExplanation(await aiExplain(roomId, game.getViewport()));
        });

    const disabled = busy !== null || previewing;

    return (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[min(640px,calc(100vw-1.5rem))] flex flex-col gap-2 items-stretch">
            {explanation && (
                <div className="p-4 rounded-xl bg-slate-900/90 backdrop-blur-lg border border-slate-800/60 shadow-xl text-slate-200 text-sm">
                    <div className="flex items-start justify-between gap-3">
                        <h3 className="font-semibold text-white">{explanation.title}</h3>
                        <button onClick={() => setExplanation(null)} className="text-slate-500 hover:text-white" aria-label="Close explanation">
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                    <p className="mt-1 text-slate-300 leading-relaxed">{explanation.summary}</p>
                    {explanation.actionItems.length > 0 && (
                        <ul className="mt-2 space-y-1 list-disc list-inside text-slate-300">
                            {explanation.actionItems.map((item, i) => <li key={i}>{item}</li>)}
                        </ul>
                    )}
                </div>
            )}

            {error && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-red-950/80 border border-red-900/60 text-red-200 text-xs flex items-center justify-between gap-3">
                    <span>{error}</span>
                    <button onClick={() => setError(null)} aria-label="Dismiss error"><X className="w-3.5 h-3.5" /></button>
                </div>
            )}

            {previewing ? (
                <div className="flex items-center justify-between gap-3 p-2 pl-4 rounded-xl bg-slate-900/80 backdrop-blur-lg border border-purple-500/40 shadow-xl">
                    <span className="text-xs text-purple-200">Preview from AI. Add it to the board?</span>
                    <div className="flex gap-2">
                        <button onClick={discard} className="px-3 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-slate-800 flex items-center gap-1.5">
                            <X className="w-3.5 h-3.5" /> Discard
                        </button>
                        <button onClick={accept} className="px-3 py-1.5 rounded-lg text-xs bg-purple-600 text-white hover:bg-purple-500 flex items-center gap-1.5">
                            <Check className="w-3.5 h-3.5" /> Accept
                        </button>
                    </div>
                </div>
            ) : (
                <div className="flex flex-col gap-2 p-2 rounded-xl bg-slate-900/40 backdrop-blur-lg border border-slate-800/40 shadow-xl">
                    <form
                        className="flex gap-2"
                        onSubmit={(e) => { e.preventDefault(); generate(); }}
                    >
                        <div className="relative flex-1">
                            <Sparkles className="w-3.5 h-3.5 text-purple-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                                value={prompt}
                                onChange={(e) => setPrompt(e.target.value)}
                                maxLength={500}
                                disabled={disabled}
                                placeholder="Describe a diagram: &ldquo;user login flow with 3 steps&rdquo;"
                                className="w-full pl-9 pr-3 py-2 rounded-lg bg-slate-950/60 border border-slate-800/60 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-purple-500/60 disabled:opacity-60"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={disabled || prompt.trim().length < 3}
                            className="px-4 py-2 rounded-lg text-sm bg-purple-600 text-white hover:bg-purple-500 disabled:opacity-40 disabled:hover:bg-purple-600 flex items-center gap-2"
                        >
                            {busy === "generate" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            Generate
                        </button>
                    </form>
                    <div className="flex gap-1.5 flex-wrap">
                        <AiChip onClick={suggest} disabled={disabled} loading={busy === "suggest"} icon={<Lightbulb className="w-3.5 h-3.5" />} label="Suggest next" />
                        <AiChip onClick={cleanup} disabled={disabled} loading={busy === "cleanup"} icon={<Wand2 className="w-3.5 h-3.5" />} label="Clean up sketch" />
                        <AiChip onClick={explain} disabled={disabled} loading={busy === "explain"} icon={<FileText className="w-3.5 h-3.5" />} label="Explain board" />
                    </div>
                </div>
            )}
        </div>
    );
}

function AiChip({ onClick, disabled, loading, icon, label }: {
    onClick: () => void;
    disabled: boolean;
    loading: boolean;
    icon: React.ReactNode;
    label: string;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            className="px-3 py-1.5 rounded-lg text-xs text-slate-300 bg-slate-800/50 hover:bg-slate-700/60 hover:text-white disabled:opacity-40 flex items-center gap-1.5 transition-colors"
        >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : icon}
            {label}
        </button>
    );
}

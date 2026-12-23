"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, FileText, Lightbulb, Loader2, Sparkles, Wand2, X } from "lucide-react";
import type { Game } from "../draw/Game";
import { aiCleanup, aiErrorMessage, aiExplain, aiGenerate, aiSuggest, type Explanation } from "../draw/ai";
import type { Shape } from "../draw/types";

type AiAction = "generate" | "suggest" | "cleanup" | "explain";

/** Floating AI assistant. Results are previewed on the canvas and only added on Accept. */
export function AiPanel({ game, roomId, dark, hasGhost }: { game: Game; roomId: number; dark: boolean; hasGhost: boolean }) {
    const [prompt, setPrompt] = useState("");
    const [busy, setBusy] = useState<AiAction | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [explanation, setExplanation] = useState<Explanation | null>(null);
    // Collapsed by default so it never covers the drawing area.
    const [open, setOpen] = useState(false);

    // Esc discards a pending preview.
    useEffect(() => {
        if (!hasGhost) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") game.discardGhost();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [hasGhost, game]);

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

    const preview = (shapes: Shape[]) => {
        if (shapes.length === 0) {
            setError("The AI had nothing to add. Try a more specific request.");
            return;
        }
        game.setGhost(shapes);
    };

    const generate = () => {
        if (prompt.trim().length < 3) return;
        run("generate", async () => {
            const { shapes } = await aiGenerate(roomId, prompt.trim(), game.getVisibleRect());
            preview(shapes);
        });
    };

    const suggest = () =>
        run("suggest", async () => {
            const { shapes } = await aiSuggest(roomId, game.getVisibleRect());
            preview(shapes);
        });

    const cleanup = () =>
        run("cleanup", async () => {
            const { replacements } = await aiCleanup(roomId, game.getVisibleRect());
            if (replacements.length === 0) {
                setError("No rough shapes found to clean up.");
                return;
            }
            game.previewReplacements(replacements);
        });

    const explain = () =>
        run("explain", async () => {
            setExplanation(await aiExplain(roomId, game.getVisibleRect()));
        });

    const disabled = busy !== null || hasGhost;
    const expanded = open || hasGhost || busy !== null || explanation !== null || error !== null;

    const card = dark
        ? "bg-[#232329] border-[#3a3a42] text-slate-100"
        : "bg-white border-[#e4e4ea] text-slate-800";
    const muted = dark ? "text-slate-400" : "text-slate-500";

    if (!expanded) {
        return (
            <button
                onClick={() => setOpen(true)}
                className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 rounded-full bg-purple-600 px-5 py-2.5 text-sm font-medium text-white shadow-lg hover:bg-purple-500 transition"
            >
                <Sparkles className="w-4 h-4" /> Ask AI
            </button>
        );
    }

    return (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 w-[min(620px,calc(100vw-1.5rem))] flex flex-col gap-2 items-stretch">
            {explanation && (
                <div className={`p-4 rounded-xl border shadow-lg text-sm ${card}`}>
                    <div className="flex items-start justify-between gap-3">
                        <h3 className="font-semibold">{explanation.title}</h3>
                        <button onClick={() => setExplanation(null)} className={muted} aria-label="Close explanation">
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                    <p className={`mt-1 leading-relaxed ${muted}`}>{explanation.summary}</p>
                    {explanation.actionItems.length > 0 && (
                        <ul className={`mt-2 space-y-1 list-disc list-inside ${muted}`}>
                            {explanation.actionItems.map((item, i) => <li key={i}>{item}</li>)}
                        </ul>
                    )}
                </div>
            )}

            {error && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs flex items-center justify-between gap-3">
                    <span>{error}</span>
                    <button onClick={() => setError(null)} aria-label="Dismiss error"><X className="w-3.5 h-3.5" /></button>
                </div>
            )}

            {hasGhost ? (
                <div className={`flex items-center justify-between gap-3 p-2 pl-4 rounded-xl border shadow-lg ${card}`} style={{ borderColor: "#a855f7" }}>
                    <span className="text-xs text-purple-500 font-medium">Preview from AI. Add it to the board?</span>
                    <div className="flex gap-2">
                        <button onClick={() => game.discardGhost()} className={`px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 ${dark ? "hover:bg-white/10" : "hover:bg-slate-100"}`}>
                            <X className="w-3.5 h-3.5" /> Discard
                        </button>
                        <button onClick={() => game.acceptGhost()} className="px-3 py-1.5 rounded-lg text-xs bg-purple-600 text-white hover:bg-purple-500 flex items-center gap-1.5">
                            <Check className="w-3.5 h-3.5" /> Accept
                        </button>
                    </div>
                </div>
            ) : (
                <div className={`flex flex-col gap-2 p-2 rounded-xl border shadow-lg ${card}`}>
                    <button onClick={() => setOpen(false)} aria-label="Collapse AI panel" className={`self-end -mb-1 flex items-center gap-1 text-[11px] ${muted}`}>
                        Hide <ChevronDown className="w-3 h-3" />
                    </button>
                    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); generate(); }}>
                        <div className="relative flex-1">
                            <Sparkles className="w-3.5 h-3.5 text-purple-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                                value={prompt}
                                onChange={(e) => setPrompt(e.target.value)}
                                maxLength={500}
                                disabled={disabled}
                                placeholder="Describe a diagram, e.g. user login flow with 3 steps"
                                className={`w-full pl-9 pr-3 py-2 rounded-lg border text-sm focus:outline-none focus:border-purple-500 disabled:opacity-60 ${dark ? "bg-[#1a1a1f] border-[#3a3a42] placeholder:text-slate-500" : "bg-slate-50 border-[#e4e4ea] placeholder:text-slate-400"}`}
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
                        <Chip dark={dark} onClick={suggest} disabled={disabled} loading={busy === "suggest"} icon={<Lightbulb className="w-3.5 h-3.5" />} label="Suggest next" />
                        <Chip dark={dark} onClick={cleanup} disabled={disabled} loading={busy === "cleanup"} icon={<Wand2 className="w-3.5 h-3.5" />} label="Clean up sketch" />
                        <Chip dark={dark} onClick={explain} disabled={disabled} loading={busy === "explain"} icon={<FileText className="w-3.5 h-3.5" />} label="Explain board" />
                    </div>
                </div>
            )}
        </div>
    );
}

function Chip({ onClick, disabled, loading, icon, label, dark }: {
    onClick: () => void;
    disabled: boolean;
    loading: boolean;
    icon: React.ReactNode;
    label: string;
    dark: boolean;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            className={`px-3 py-1.5 rounded-lg text-xs disabled:opacity-40 flex items-center gap-1.5 transition-colors ${dark ? "bg-white/10 hover:bg-white/20" : "bg-slate-100 hover:bg-slate-200"}`}
        >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : icon}
            {label}
        </button>
    );
}

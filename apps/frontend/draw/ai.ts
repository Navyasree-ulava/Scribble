import axios from "axios";
import { HTTP_BACKEND } from "../config";
import { authHeaders } from "./http";
import type { Shape } from "./types";

/** The visible part of the board in board coordinates (x, y is the top-left corner). */
export type Viewport = { x: number; y: number; width: number; height: number };

export type Explanation = {
    title: string;
    summary: string;
    actionItems: string[];
};

export type Replacement = { replaces: number; shape: Shape };

/** Turn an axios failure into a message that is safe to show the user. */
export function aiErrorMessage(e: unknown): string {
    if (axios.isAxiosError(e)) {
        const msg = e.response?.data?.message;
        if (typeof msg === "string") return msg;
        if (e.response?.status === 401) return "Your session expired. Please sign in again.";
    }
    return "Something went wrong talking to the AI. Please try again.";
}

async function post<T>(path: string, body: object): Promise<T> {
    // AI calls can take a while on hard prompts; give them room.
    const res = await axios.post(`${HTTP_BACKEND}${path}`, body, {
        headers: authHeaders(),
        timeout: 120_000,
    });
    return res.data;
}

export const aiGenerate = (roomId: number, prompt: string, viewport: Viewport) =>
    post<{ shapes: Shape[] }>("/ai/generate", { roomId, prompt, viewport });

export const aiSuggest = (roomId: number, viewport: Viewport) =>
    post<{ shapes: Shape[] }>("/ai/suggest", { roomId, viewport });

export const aiExplain = (roomId: number, viewport: Viewport) =>
    post<Explanation>("/ai/explain", { roomId, viewport });

export const aiCleanup = (roomId: number, viewport: Viewport) =>
    post<{ replacements: Replacement[] }>("/ai/cleanup", { roomId, viewport });

"use client";

import axios from "axios";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { HTTP_BACKEND, WS_URL } from "../config";
import { clearToken, getToken, useRequireAuth } from "../lib/auth";
import { Canvas, type ConnectionStatus } from "./Canvas";

const MAX_BACKOFF_MS = 10_000;

export function RoomCanvas({ roomId }: { roomId: string }) {
    const router = useRouter();
    const authed = useRequireAuth();
    const [socket, setSocket] = useState<WebSocket | null>(null);
    const [status, setStatus] = useState<ConnectionStatus>("connecting");

    useEffect(() => {
        if (!authed) return;
        const token = getToken();
        if (!token) return;

        let closed = false;
        let attempt = 0;
        let everOpened = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let ws: WebSocket | undefined;

        // The server drops sockets with a bad token without saying why, which
        // from here looks like a connection that never opens. Ask the REST API
        // so an expired session sends the user to log in instead of looping.
        const checkSession = async () => {
            try {
                await axios.get(`${HTTP_BACKEND}/rooms`, { headers: { Authorization: token } });
            } catch (err) {
                if (axios.isAxiosError(err) && err.response?.status === 401) {
                    clearToken();
                    router.replace(`/login?next=${encodeURIComponent(`/canvas/${roomId}`)}`);
                }
            }
        };

        const connect = () => {
            ws = new WebSocket(`${WS_URL}?token=${token}`);
            const current = ws;

            current.onopen = () => {
                attempt = 0;
                everOpened = true;
                setSocket(current);
                setStatus("online");
            };
            current.onclose = () => {
                if (closed || current !== ws) return;
                setStatus(everOpened ? "offline" : "connecting");
                attempt += 1;
                if (!everOpened && attempt === 2) void checkSession();
                timer = setTimeout(connect, Math.min(500 * 2 ** attempt, MAX_BACKOFF_MS));
            };
            current.onerror = () => current.close();
        };

        connect();

        return () => {
            closed = true;
            clearTimeout(timer);
            ws?.close();
        };
    }, [authed, roomId, router]);

    if (!authed || !socket) {
        return (
            <div className="h-screen w-full flex items-center justify-center bg-white text-slate-500 font-medium">
                <div className="flex flex-col items-center gap-4">
                    <div className="w-6 h-6 border-2 border-purple-500/30 border-t-purple-500 rounded-full animate-spin" />
                    <span className="text-xs uppercase tracking-widest opacity-70">Opening your board</span>
                </div>
            </div>
        );
    }

    return <Canvas roomId={roomId} socket={socket} status={status} />;
}

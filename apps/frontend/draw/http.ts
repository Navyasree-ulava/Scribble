import { HTTP_BACKEND } from "../config"
import axios from "axios";
import type { Shape } from "./types";

export function authHeaders() {
    const token = typeof window !== "undefined" ? localStorage.getItem("token") : null;
    return { Authorization: token ?? "" };
}

export type StoredShape = { id: number; shape: Shape };

/** Load every saved shape of a room, oldest first (which is also drawing order). */
export async function getExistingShapes(roomId: string): Promise<StoredShape[]> {
    const res = await axios.get(`${HTTP_BACKEND}/chats/${roomId}`, {
        headers: authHeaders(),
    });
    const messages: { id: number; message: string }[] = res.data.messages;

    const shapes: StoredShape[] = [];
    for (const x of messages) {
        // One unreadable row must not stop the whole board from loading.
        try {
            const data = JSON.parse(x.message);
            if (data?.shape) shapes.push({ id: x.id, shape: data.shape });
        } catch {
            console.warn(`Skipping unreadable shape ${x.id}`);
        }
    }
    return shapes;
}

import { HTTP_BACKEND } from "../config"
import axios from "axios";
import type { Shape } from "./Game";

export function authHeaders() {
    const token = typeof window !== "undefined" ? localStorage.getItem("token") : null;
    return { Authorization: token ?? "" };
}

export async function getExistingShapes(roomId: string): Promise<Shape[]> {
    const res = await axios.get(`${HTTP_BACKEND}/chats/${roomId}`, {
        headers: authHeaders(),
    });
    const messages: { id: number; message: string }[] = res.data.messages;

    const shapes: Shape[] = [];
    for (const x of messages) {
        // One unreadable row must not stop the whole board from loading.
        try {
            const messageData = JSON.parse(x.message);
            if (messageData?.shape) shapes.push({ ...messageData.shape, id: x.id });
        } catch {
            console.warn(`Skipping unreadable shape ${x.id}`);
        }
    }
    return shapes;
}

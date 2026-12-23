import { WebSocketServer, WebSocket, type RawData } from 'ws';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '@repo/config/env';
import { prismaClient } from '@repo/db/client';
import { WsClientMessageSchema, parseShapeMessage } from '@repo/common/types';

// Railway injects PORT; fall back to 8080 for local development.
const PORT = Number(process.env.PORT || 8080);

// Bind to 0.0.0.0 so Railway's proxy can reach the server.
const wss = new WebSocketServer({ port: PORT, host: "0.0.0.0" });

const userSockets = new Map<string, Set<WebSocket>>();
const SocketUsers = new Map<WebSocket, string>();
const rooms = new Map<number, Set<WebSocket>>();

function broadcast(roomId: number, payload: unknown) {
    const data = JSON.stringify(payload);
    rooms.get(roomId)?.forEach((socket) => {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(data);
        }
    });
}

function checkUser(token: string) {
    try {
        const decodedToken = jwt.verify(token, JWT_SECRET);
        if(!decodedToken || typeof decodedToken === "string") {
            return null;
        }
        return decodedToken.userId;
    } catch (error) {
        return null;
    }
}

wss.on('connection', function connection(ws, request) {
    const url = request.url;
    if(!url) {
        return;
    }
    const queryParams = new URLSearchParams(url.split('?')[1]);
    const token = queryParams.get('token') || "";
    if(!token) {
        ws.close();
        return;
    }
    const userId = checkUser(token);

    if(!userId) {
        ws.close();
        return;
    }

    if (!userSockets.has(userId)) {
        userSockets.set(userId, new Set());
    }
    userSockets.get(userId)!.add(ws);
    SocketUsers.set(ws, userId);
    
    const handleMessage = async (data: RawData) => {
        try {
            let raw: unknown;
            try {
                raw = JSON.parse(data.toString());
            } catch {
                return;
            }

            // Every client message is validated against the shared schema, so
            // a malformed or oversized payload is dropped before it touches
            // the database or other clients.
            const parsed = WsClientMessageSchema.safeParse(raw);
            if (!parsed.success) {
                ws.send(JSON.stringify({ type: "error", message: "Invalid message" }));
                return;
            }
            const msg = parsed.data;

            if (msg.type === "join") {
                // Only existing rooms can be joined; otherwise any id would
                // silently create an in-memory room.
                const room = await prismaClient.room.findUnique({
                    where: { id: msg.roomId },
                    select: { id: true },
                });
                if (!room) {
                    ws.send(JSON.stringify({ type: "error", message: "Room not found" }));
                    return;
                }
                if (!rooms.has(msg.roomId)) {
                    rooms.set(msg.roomId, new Set());
                }
                rooms.get(msg.roomId)!.add(ws);
                return;
            }

            if (msg.type === "chat") {
                if (!rooms.get(msg.roomId)?.has(ws)) {
                    ws.send(JSON.stringify({
                        type: "error",
                        message: "You are not a member of this room"
                    }));
                    return;
                }

                const shape = parseShapeMessage(msg.message);
                if (!shape) {
                    ws.send(JSON.stringify({ type: "error", message: "Invalid shape" }));
                    return;
                }
                // Store the re-serialised, validated shape rather than the raw
                // client string so no extra fields are persisted.
                const message = JSON.stringify({ shape });

                const chat = await prismaClient.chat.create({
                    data: { roomId: msg.roomId, message, userId }
                });

                broadcast(msg.roomId, {
                    type: "chat",
                    message,
                    userId,
                    id: chat.id,
                    clientId: msg.clientId
                });
                return;
            }

            if (msg.type === "update") {
                if (!rooms.get(msg.roomId)?.has(ws)) {
                    ws.send(JSON.stringify({
                        type: "error",
                        message: "You are not a member of this room"
                    }));
                    return;
                }

                const shape = parseShapeMessage(msg.message);
                if (!shape) {
                    ws.send(JSON.stringify({ type: "error", message: "Invalid shape" }));
                    return;
                }
                const message = JSON.stringify({ shape });

                // Scoped to the room, like delete, so an id from another room
                // cannot be overwritten.
                const { count } = await prismaClient.chat.updateMany({
                    where: { id: msg.id, roomId: msg.roomId },
                    data: { message }
                });
                if (count === 0) {
                    return;
                }

                broadcast(msg.roomId, { type: "update", id: msg.id, message, userId, clientId: msg.clientId });
                return;
            }

            if (msg.type === "delete") {
                if (!rooms.get(msg.roomId)?.has(ws)) {
                    ws.send(JSON.stringify({
                        type: "error",
                        message: "You are not a member of this room"
                    }));
                    return;
                }

                // Scope the delete to the room: the id alone is not enough,
                // otherwise a member of room A could erase shapes in room B.
                const { count } = await prismaClient.chat.deleteMany({
                    where: { id: msg.id, roomId: msg.roomId }
                });
                if (count === 0) {
                    return;
                }

                broadcast(msg.roomId, { type: "delete", id: msg.id, userId });
                return;
            }

            if (msg.type === "leave") {
                rooms.get(msg.roomId)?.delete(ws);
                if (rooms.get(msg.roomId)?.size === 0) {
                    rooms.delete(msg.roomId);
                }
            }
        } catch (e) {
            console.error(e);
        }
    };

    // Handle one socket's messages strictly in order. Joining does an async
    // database lookup, so without this a "chat" sent right after a "join"
    // could be checked before the join finished and wrongly be rejected.
    let queue: Promise<void> = Promise.resolve();
    ws.on('message', (data) => {
        queue = queue.then(() => handleMessage(data));
    });

    ws.on('close', function close() {
        // Find which user this socket belongs to
        const userId = SocketUsers.get(ws);
        if (!userId) return;

        // Remove socket from all rooms it was part of
        for (const [roomId, sockets] of rooms.entries()) {
            sockets.delete(ws);

            // Delete room if no sockets are left
            if (sockets.size === 0) {
                rooms.delete(roomId);
            }
        }
        userSockets.get(userId)?.delete(ws);
        if (userSockets.get(userId)?.size === 0) {
            userSockets.delete(userId);
        }
        SocketUsers.delete(ws);
    })

});

console.log(`WebSocket server listening on port ${PORT}`);

const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    wss.close(() => {
        void prismaClient.$disconnect().then(() => process.exit(0));
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));




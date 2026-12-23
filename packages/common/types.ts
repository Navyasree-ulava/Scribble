import { z } from "zod";

// CreateUserSchema
export const CreateUserSchema = z.object({
    email: z.string().email(),
    password: z.string().min(6).max(20),
    name: z.string()
})

export type CreateUserSchema = z.infer<typeof CreateUserSchema>;

export const SigninUserSchema = z.object({
    email: z.string().email(),
    password: z.string().min(6).max(20)
})

export type SigninUserSchema = z.infer<typeof SigninUserSchema>;

export const CreateRoomSchema = z.object({
    slug: z.string().min(3).max(20)
})

export type CreateRoomSchema = z.infer<typeof CreateRoomSchema>;

// ---------------------------------------------------------------------------
// Canvas shapes
//
// Single source of truth for what a drawable shape looks like. The WebSocket
// server validates every incoming shape against it, and the AI endpoints use
// the same schema both to describe the board to Claude and to validate what
// Claude sends back, so a model hallucination can never reach the database.
// ---------------------------------------------------------------------------

const coord = z.number().finite().min(-20000).max(20000);

// Optional look of a shape. Everything has a default on the client, so shapes
// saved before styling existed (and AI output) still render.
const color = z.string().max(30).regex(/^(transparent|#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/);
const style = {
    stroke: color.optional(),
    fill: color.optional(),
    strokeWidth: z.number().min(1).max(12).optional(),
    roughness: z.number().min(0).max(3).optional(),
    // Fixes the hand-drawn wobble so a shape looks identical on every screen.
    seed: z.number().int().min(0).max(2_147_483_647).optional(),
};

export const ShapeSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("rect"),
        x: coord, y: coord,
        width: coord, height: coord,
        ...style,
    }),
    z.object({
        type: z.literal("diamond"),
        x: coord, y: coord,
        width: coord, height: coord,
        ...style,
    }),
    z.object({
        type: z.literal("ellipse"),
        x: coord, y: coord,
        width: coord, height: coord,
        ...style,
    }),
    // Legacy circle, still drawn so old boards keep working.
    z.object({
        type: z.literal("circle"),
        centerX: coord, centerY: coord,
        radius: coord,
        ...style,
    }),
    z.object({
        type: z.literal("pencil"),
        points: z.array(z.object({ x: coord, y: coord })).min(2).max(5000),
        ...style,
    }),
    z.object({
        type: z.literal("text"),
        text: z.string().min(1).max(1000),
        // y is the baseline of the first line. With align "center", x is the
        // horizontal centre of the text instead of its left edge.
        x: coord, y: coord,
        fontSize: z.number().min(8).max(200).optional(),
        align: z.enum(["left", "center"]).optional(),
        ...style,
    }),
    z.object({
        type: z.literal("line"),
        x1: coord, y1: coord, x2: coord, y2: coord,
        ...style,
    }),
    z.object({
        type: z.literal("arrow"),
        x1: coord, y1: coord, x2: coord, y2: coord,
        ...style,
    }),
]);

export type ShapeData = z.infer<typeof ShapeSchema>;

/** A shape as stored/broadcast: the shape plus its database id. */
export type StoredShape = ShapeData & { id: number };

/**
 * Parse the JSON string kept in `Chat.message` ({ shape }) into a validated
 * shape. Returns null for legacy or corrupt rows instead of throwing, so one
 * bad row cannot break loading a whole room.
 */
export function parseShapeMessage(message: string): ShapeData | null {
    try {
        const parsed = ShapeSchema.safeParse(JSON.parse(message)?.shape);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------
// WebSocket protocol (client -> server)
// ---------------------------------------------------------------------------

export const WsClientMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("join"), roomId: z.coerce.number().int().positive() }),
    z.object({ type: z.literal("leave"), roomId: z.coerce.number().int().positive() }),
    z.object({
        type: z.literal("chat"),
        roomId: z.coerce.number().int().positive(),
        // JSON string of { shape }. Size-capped, then validated separately.
        message: z.string().max(200_000),
        // Chosen by the sender so it can draw the shape immediately and match
        // it to the server's confirmation (and so undo can refer to it).
        clientId: z.string().max(64).optional(),
    }),
    z.object({
        type: z.literal("update"),
        roomId: z.coerce.number().int().positive(),
        id: z.coerce.number().int().positive(),
        message: z.string().max(200_000),
        // Identifies the sending canvas, so it can ignore its own echo while
        // other tabs of the same user still apply the change.
        clientId: z.string().max(64).optional(),
    }),
    z.object({
        type: z.literal("delete"),
        roomId: z.coerce.number().int().positive(),
        id: z.coerce.number().int().positive(),
    }),
]);

export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;

// ---------------------------------------------------------------------------
// AI endpoints
// ---------------------------------------------------------------------------

// The visible part of the canvas in board coordinates. x and y are the top-left
// corner, so the AI draws where the user is actually looking after panning.
const viewport = z.object({
    x: z.number().finite().min(-20000).max(20000).optional(),
    y: z.number().finite().min(-20000).max(20000).optional(),
    width: z.number().min(200).max(20000),
    height: z.number().min(200).max(20000),
});

export const AiGenerateSchema = z.object({
    roomId: z.number().int().positive(),
    prompt: z.string().trim().min(3).max(500),
    viewport,
});

export const AiCleanupSchema = z.object({
    roomId: z.number().int().positive(),
    // Shape ids to clean. Omit to clean every pencil stroke in the room.
    shapeIds: z.array(z.number().int().positive()).max(200).optional(),
    viewport,
});

export const AiRoomSchema = z.object({
    roomId: z.number().int().positive(),
    viewport,
});

export type AiGenerateInput = z.infer<typeof AiGenerateSchema>;
export type AiCleanupInput = z.infer<typeof AiCleanupSchema>;
export type AiRoomInput = z.infer<typeof AiRoomSchema>;

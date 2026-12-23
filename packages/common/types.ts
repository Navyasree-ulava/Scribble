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

export const ShapeSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("rect"),
        x: coord, y: coord,
        width: coord, height: coord,
    }),
    z.object({
        type: z.literal("circle"),
        centerX: coord, centerY: coord,
        radius: coord,
    }),
    z.object({
        type: z.literal("pencil"),
        points: z.array(z.object({ x: coord, y: coord })).min(2).max(5000),
    }),
    z.object({
        type: z.literal("text"),
        text: z.string().min(1).max(500),
        x: coord, y: coord,
    }),
    z.object({
        type: z.literal("line"),
        x1: coord, y1: coord, x2: coord, y2: coord,
    }),
    z.object({
        type: z.literal("arrow"),
        x1: coord, y1: coord, x2: coord, y2: coord,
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

const viewport = z.object({
    width: z.number().min(200).max(10000),
    height: z.number().min(200).max(10000),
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

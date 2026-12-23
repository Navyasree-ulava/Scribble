import express from "express";
import jwt from "jsonwebtoken";
import { JWT_SECRET, PORT } from '@repo/config/env';
import {
    CreateUserSchema, SigninUserSchema, CreateRoomSchema,
    AiGenerateSchema, AiCleanupSchema, AiRoomSchema,
} from "@repo/common/types";
import { prismaClient } from "@repo/db/client";
import bcrypt from "bcrypt";
import { authMiddleware } from "./middleware.js";
import cors from "cors";
import { AiError, cleanupSketch, explainBoard, generateDiagram, suggestNext } from "./ai.js";
import { createRateLimiter, rowsToShapes } from "./ai-core.js";

const app = express();
app.use(express.json());

// Comma-separated list of allowed origins, e.g. "https://your-app.vercel.app".
// Falls back to allowing any origin so local development keeps working.
//
// Each entry is normalized: a pasted trailing slash would otherwise never match,
// because browsers send the Origin header without one. That mismatch is silent
// and surfaces only as a browser CORS error, so it is worth handling here.
const allowedOrigins = (process.env.CORS_ORIGIN || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);

if (process.env.NODE_ENV === "production" && allowedOrigins.length === 0) {
    console.warn(
        "CORS_ORIGIN is not set, so every origin is allowed. Set it to your " +
        "frontend URL (comma separated) to restrict access."
    );
} else if (allowedOrigins.length > 0) {
    console.log(`CORS: allowing origins -> ${allowedOrigins.join(", ")}`);
}

app.use(
    cors({
        origin: allowedOrigins.length > 0 ? allowedOrigins : true,
        methods: ["GET", "POST", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
    })
);
app.get("/health", (req, res) => {
    res.send("OK");
});

app.post("/signup", async (req, res) => {

    const body = req.body;
    const parsedData = CreateUserSchema.safeParse(body);
    if(!parsedData.success) {
        return res.status(400).json({
            message: parsedData.error.flatten().fieldErrors
        })
    }

    try {
        const userInfo = await prismaClient.user.create({
        data: {
            email: parsedData.data.email,
            password: await bcrypt.hash(parsedData.data.password, 10),
            name: parsedData.data.name
        }
    })

    return res.json({
        userId: userInfo.id
    })
    } catch (e) {
        // P2002 is Prisma's unique constraint violation, i.e. the email is taken.
        if ((e as { code?: string })?.code === "P2002") {
            return res.status(409).json({
                message: "An account with this email already exists. Try logging in instead."
            })
        }
        console.error(e);
        return res.status(500).json({
            message: "Could not create your account. Please try again."
        })
    }

})

app.post("/signin", async (req, res) => {

    const body = req.body;
    const parsedData = SigninUserSchema.safeParse(body);
    if(!parsedData.success) {
        return res.status(400).json({
            message: "Enter a valid email and a password of 6 to 20 characters"
        })
    }

    const user = await prismaClient.user.findUnique({
        where: {
            email: parsedData.data.email
        }
    })

    // One message for both cases so the response does not reveal which emails
    // have accounts. The compare still runs on a miss to keep timing similar.
    const passwordMatch = await bcrypt.compare(
        parsedData.data.password,
        user?.password ?? "$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi"
    );

    if(!user || !passwordMatch) {
        return res.status(401).json({
            message: "Incorrect email or password"
        })
    }

    const token = jwt.sign({
        userId: user.id
    }, JWT_SECRET);
    res.json({
        token
    })
})

app.post("/room", authMiddleware, async (req, res) => {

    const parsedData = CreateRoomSchema.safeParse(req.body);
    if(!parsedData.success) {
        return res.status(400).json({
            message: parsedData.error.flatten().fieldErrors
        })
    }

    // @ts-ignore
    const user = req.userId;
    try {
        const room = await prismaClient.room.create({
            data: {
                slug: parsedData.data.slug,
                adminId: user
            }
        })
        return res.json({
            roomId: room.id
        })
    } catch (e) {
        return res.status(400).json({
            message: "Room already exists with this name, please try with a diff name"
        })
    }
    
})

app.get("/rooms", authMiddleware, async (req, res) => {
    // @ts-ignore
    const user = req.userId;
    try {
        const rooms = await prismaClient.room.findMany({
            where: {
                adminId: user
            }
        })
        res.json({ rooms })
    } catch (e) {
        res.status(500).json({
            message: "Internal server error"
        })
    }
})

// Upper bound on shapes loaded for one room. Generous enough for any real
// drawing, but still a ceiling so a huge room cannot exhaust memory.
const MAX_SHAPES_PER_ROOM = 5000;

app.get("/chats/:roomId", authMiddleware, async (req, res) => {
    const roomId = Number(req.params.roomId);
    if (!Number.isInteger(roomId) || roomId <= 0) {
        return res.status(400).json({ message: "Invalid room id", messages: [] });
    }
    try {
        // Oldest first so shapes render in the order they were drawn (z-order).
        const messages = await prismaClient.chat.findMany({
            where: { roomId },
            orderBy: { id: "asc" },
            take: MAX_SHAPES_PER_ROOM
        })
        res.json({messages})
    } catch (e) {
        console.error(e);
        res.status(500).json({ messages: [] });
    }
})

app.get("/room/:slug", async (req, res) => {
    const slug = req.params.slug;

    const room = await prismaClient.room.findFirst({
        where: { slug }
    });

    if (!room) {
        return res.status(404).json({
            message: "Room not found"
        });
    }

    res.json({ room });
});

// ---------------------------------------------------------------------------
// AI features. The server loads the board from the database itself rather
// than trusting a client-supplied copy, and returns validated shapes that the
// client then draws through the normal WebSocket path.
// ---------------------------------------------------------------------------

// 12 AI calls per user per minute.
const aiLimiter = createRateLimiter(12, 60_000);

type AuthedRequest = express.Request & { userId?: string };

function aiRoute<T>(
    schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
    handler: (input: T, shapes: ReturnType<typeof rowsToShapes>) => Promise<unknown>,
): express.RequestHandler {
    return async (req, res) => {
        const userId = (req as AuthedRequest).userId ?? "";
        const limit = aiLimiter(userId);
        if (!limit.ok) {
            res.setHeader("Retry-After", String(limit.retryAfterSec));
            return res.status(429).json({ message: `Slow down: try again in ${limit.retryAfterSec}s.` });
        }

        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ message: "Invalid request" });
        }
        const input = parsed.data as T & { roomId: number };

        try {
            const room = await prismaClient.room.findUnique({ where: { id: input.roomId }, select: { id: true } });
            if (!room) return res.status(404).json({ message: "Room not found" });

            const rows = await prismaClient.chat.findMany({
                where: { roomId: input.roomId },
                orderBy: { id: "asc" },
                take: MAX_SHAPES_PER_ROOM,
                select: { id: true, message: true },
            });
            res.json(await handler(input, rowsToShapes(rows)));
        } catch (e) {
            if (e instanceof AiError) {
                return res.status(e.status).json({ message: e.message });
            }
            console.error(e);
            res.status(500).json({ message: "Internal server error" });
        }
    };
}

app.post("/ai/generate", authMiddleware, aiRoute(AiGenerateSchema, async (input, shapes) => ({
    shapes: await generateDiagram(input.prompt, shapes, input.viewport),
})));

app.post("/ai/suggest", authMiddleware, aiRoute(AiRoomSchema, async (input, shapes) => ({
    shapes: await suggestNext(shapes, input.viewport),
})));

app.post("/ai/explain", authMiddleware, aiRoute(AiRoomSchema, async (_input, shapes) => (
    await explainBoard(shapes)
)));

app.post("/ai/cleanup", authMiddleware, aiRoute(AiCleanupSchema, async (input, shapes) => {
    const wanted = input.shapeIds ? new Set(input.shapeIds) : null;
    const strokes = shapes.filter(
        (s): s is Extract<typeof s, { type: "pencil" }> =>
            s.type === "pencil" && (!wanted || wanted.has(s.id)),
    );
    return { replacements: await cleanupSketch(strokes) };
}));

const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`HTTP server listening on port ${PORT}`);
});

const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    server.close(() => {
        void prismaClient.$disconnect().then(() => process.exit(0));
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
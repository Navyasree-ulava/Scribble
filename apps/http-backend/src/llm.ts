/**
 * Minimal provider-agnostic LLM client for structured (JSON) output.
 *
 * Gemini and Grok (xAI) both expose an OpenAI-compatible chat completions API
 * with JSON-schema output, so one small fetch based client covers both and the
 * rest of the app never needs to know which provider is in use.
 *
 * Pick a provider by setting its key in the environment:
 *   GEMINI_API_KEY  -> Google Gemini
 *   XAI_API_KEY     -> xAI Grok
 * Set AI_PROVIDER=gemini|grok to choose when both keys are present.
 */
import { z } from "zod";

export type Provider = "gemini" | "grok";

type ProviderConfig = {
    name: Provider;
    label: string;
    baseUrl: string;
    apiKey: string;
    model: string;
};

export class LlmError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

const DEFAULT_MODELS: Record<Provider, string> = {
    gemini: "gemini-2.5-flash",
    grok: "grok-4",
};

const BASE_URLS: Record<Provider, string> = {
    gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
    grok: "https://api.x.ai/v1",
};

/** Resolve which provider to use from the environment; null if none is set. */
export function resolveProvider(env: NodeJS.ProcessEnv = process.env): ProviderConfig | null {
    const keys: Record<Provider, string | undefined> = {
        gemini: env.GEMINI_API_KEY?.trim() || undefined,
        grok: env.XAI_API_KEY?.trim() || env.GROK_API_KEY?.trim() || undefined,
    };

    const requested = env.AI_PROVIDER?.trim().toLowerCase();
    let name: Provider | undefined;
    if (requested === "gemini" || requested === "grok") {
        name = requested;
    } else {
        name = keys.gemini ? "gemini" : keys.grok ? "grok" : undefined;
    }
    if (!name || !keys[name]) return null;

    return {
        name,
        label: name === "gemini" ? "Gemini" : "Grok",
        baseUrl: BASE_URLS[name],
        apiKey: keys[name]!,
        model: env.AI_MODEL?.trim() || DEFAULT_MODELS[name],
    };
}

export function providerSummary() {
    const p = resolveProvider();
    return p ? `${p.label} (${p.model})` : "none configured";
}

/** Models rarely wrap JSON in markdown fences when told not to, but be tolerant. */
export function extractJson(text: string): unknown {
    const trimmed = text.trim();
    const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    return JSON.parse(fenced ? fenced[1]! : trimmed);
}

// Keywords that providers reject or that blow up their constraint compiler.
// Everything we strip here is still enforced by zod when the reply is parsed.
const UNSUPPORTED_KEYWORDS = new Set([
    "$schema", "maxItems", "minItems", "minimum", "maximum", "exclusiveMinimum",
    "exclusiveMaximum", "minLength", "maxLength", "pattern", "format",
]);

export function simplifySchema(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(simplifySchema);
    if (node && typeof node === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node)) {
            if (!UNSUPPORTED_KEYWORDS.has(key)) out[key] = simplifySchema(value);
        }
        return out;
    }
    return node;
}

const TRANSIENT_STATUSES = new Set([500, 502, 503, 504]);
const RETRY_DELAYS_MS = [1000, 3000];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type AskOptions<S extends z.ZodType> = {
    system: string;
    user: string;
    schema: S;
    /** Lets short classification jobs fail fast instead of hanging. */
    timeoutMs?: number;
};

export async function askStructured<S extends z.ZodType>(
    opts: AskOptions<S>,
    fetchImpl: typeof fetch = fetch,
): Promise<z.infer<S>> {
    const provider = resolveProvider();
    if (!provider) {
        throw new LlmError(503, "AI is not configured on the server. Set GEMINI_API_KEY or XAI_API_KEY.");
    }

    const jsonSchema = simplifySchema(z.toJSONSchema(opts.schema)) as Record<string, unknown>;

    const request = () =>
        fetchImpl(`${provider.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${provider.apiKey}`,
            },
            body: JSON.stringify({
                model: provider.model,
                temperature: 0.2,
                messages: [
                    {
                        role: "system",
                        content: `${opts.system}\n\nRespond with a single JSON object only, no prose and no markdown fences.`,
                    },
                    { role: "user", content: opts.user },
                ],
                response_format: {
                    type: "json_schema",
                    json_schema: { name: "result", schema: jsonSchema },
                },
            }),
            signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
        });

    // Providers shed load with short-lived 5xx errors ("high demand"). A couple
    // of quick retries hides most of them from the user. Client errors and 429
    // are not retried: they will not succeed by asking again immediately.
    let res: Response | undefined;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
        try {
            res = await request();
        } catch (e) {
            if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
                throw new LlmError(504, `${provider.label} took too long to answer. Please try again.`);
            }
            if (attempt < RETRY_DELAYS_MS.length) {
                await sleep(RETRY_DELAYS_MS[attempt]!);
                continue;
            }
            throw new LlmError(502, `Could not reach ${provider.label}.`);
        }
        if (!TRANSIENT_STATUSES.has(res.status) || attempt === RETRY_DELAYS_MS.length) break;
        await res.body?.cancel().catch(() => {});
        await sleep(RETRY_DELAYS_MS[attempt]!);
    }
    if (!res) throw new LlmError(502, `Could not reach ${provider.label}.`);

    if (!res.ok) {
        // Log provider detail server-side only; the user gets a safe message.
        const detail = await res.text().catch(() => "");
        console.error(`${provider.label} API error ${res.status}: ${detail.slice(0, 500)}`);
        if (res.status === 401 || res.status === 403) {
            throw new LlmError(503, `The ${provider.label} API key was rejected. Check it on the server.`);
        }
        if (res.status === 429) {
            throw new LlmError(429, `${provider.label} is busy or the quota is used up. Try again in a moment.`);
        }
        if (TRANSIENT_STATUSES.has(res.status)) {
            throw new LlmError(503, `${provider.label} is busy right now. Please try again in a moment.`);
        }
        if (res.status === 404) {
            throw new LlmError(503, `Model "${provider.model}" was not found on ${provider.label}. Set AI_MODEL to a valid model.`);
        }
        throw new LlmError(502, `${provider.label} returned an error.`);
    }

    let content: string | undefined;
    try {
        const data = (await res.json()) as {
            choices?: { message?: { content?: string | null }; finish_reason?: string }[];
        };
        const choice = data.choices?.[0];
        if (choice?.finish_reason === "content_filter") {
            throw new LlmError(422, "The AI declined this request. Try rephrasing it.");
        }
        content = choice?.message?.content ?? undefined;
    } catch (e) {
        if (e instanceof LlmError) throw e;
        throw new LlmError(502, `${provider.label} returned an unreadable response.`);
    }
    if (!content) {
        throw new LlmError(502, "The AI returned an empty answer. Please try again.");
    }

    // Never trust model output: it must parse as JSON AND satisfy the schema.
    try {
        return opts.schema.parse(extractJson(content));
    } catch (e) {
        console.error(`${provider.label} output failed validation:`, e instanceof Error ? e.message : e);
        throw new LlmError(502, "The AI returned an answer in the wrong format. Please try again.");
    }
}

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { LlmError, askStructured, extractJson, resolveProvider, simplifySchema } from "../src/llm.js";

const Schema = z.object({ answer: z.string(), n: z.number() });

function reply(body: unknown, init: ResponseInit = { status: 200 }) {
    return vi.fn(async () => new Response(JSON.stringify(body), init)) as unknown as typeof fetch;
}
const completion = (content: string, finish_reason = "stop") => ({
    choices: [{ message: { content }, finish_reason }],
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

describe("simplifySchema", () => {
    it("strips array limits and numeric bounds that providers reject, recursively", () => {
        const out = simplifySchema(z.toJSONSchema(z.object({
            items: z.array(z.object({ n: z.number().min(0).max(5) })).max(80),
        })));
        expect(JSON.stringify(out)).not.toMatch(/maxItems|minimum|maximum|\$schema/);
        expect(JSON.stringify(out)).toContain("items");
    });
});

describe("resolveProvider", () => {
    it("returns null with no keys", () => {
        expect(resolveProvider({})).toBeNull();
    });

    it("picks Gemini or Grok by whichever key exists", () => {
        expect(resolveProvider({ GEMINI_API_KEY: "g" })?.name).toBe("gemini");
        expect(resolveProvider({ XAI_API_KEY: "x" })?.name).toBe("grok");
    });

    it("honours AI_PROVIDER when both are set, and ignores it if that key is missing", () => {
        expect(resolveProvider({ GEMINI_API_KEY: "g", XAI_API_KEY: "x", AI_PROVIDER: "grok" })?.name).toBe("grok");
        expect(resolveProvider({ GEMINI_API_KEY: "g", AI_PROVIDER: "grok" })).toBeNull();
    });

    it("allows overriding the model and trims whitespace", () => {
        const p = resolveProvider({ GEMINI_API_KEY: "  g  ", AI_MODEL: "my-model" })!;
        expect(p.apiKey).toBe("g");
        expect(p.model).toBe("my-model");
    });
});

describe("extractJson", () => {
    it("parses plain and fenced JSON", () => {
        expect(extractJson('{"a":1}')).toEqual({ a: 1 });
        expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    });
});

describe("askStructured", () => {
    const ask = (fetchImpl: typeof fetch) =>
        askStructured({ system: "s", user: "u", schema: Schema }, fetchImpl);

    it("fails clearly when no provider is configured", async () => {
        vi.stubEnv("GEMINI_API_KEY", "");
        vi.stubEnv("XAI_API_KEY", "");
        vi.stubEnv("GROK_API_KEY", "");
        await expect(ask(reply({}))).rejects.toMatchObject({ status: 503 });
    });

    it("returns schema-valid output and sends the key as a bearer token", async () => {
        vi.stubEnv("GEMINI_API_KEY", "secret-key");
        const f = reply(completion('{"answer":"hi","n":2}'));
        await expect(ask(f)).resolves.toEqual({ answer: "hi", n: 2 });
        const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
        expect(url).toContain("generativelanguage.googleapis.com");
        expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-key");
        const body = JSON.parse(init.body as string);
        expect(body.response_format.type).toBe("json_schema");
        expect(body.response_format.json_schema.schema.$schema).toBeUndefined();
    });

    it("rejects output that is JSON but breaks the schema", async () => {
        vi.stubEnv("XAI_API_KEY", "k");
        await expect(ask(reply(completion('{"answer":5,"n":"x"}')))).rejects.toMatchObject({ status: 502 });
    });

    it("rejects non-JSON output and empty answers", async () => {
        vi.stubEnv("XAI_API_KEY", "k");
        await expect(ask(reply(completion("sorry, I can't")))).rejects.toBeInstanceOf(LlmError);
        await expect(ask(reply({ choices: [] }))).rejects.toMatchObject({ status: 502 });
    });

    it("maps provider errors to safe messages without leaking the key", async () => {
        vi.stubEnv("GEMINI_API_KEY", "super-secret");
        vi.spyOn(console, "error").mockImplementation(() => {});
        for (const [status, expected] of [[401, 503], [429, 429], [404, 503], [400, 502]] as const) {
            const err = await ask(reply({ error: "nope" }, { status })).catch((e) => e as LlmError);
            expect(err.status).toBe(expected);
            expect(err.message).not.toContain("super-secret");
        }
    });

    it("retries transient 5xx errors and then succeeds", async () => {
        vi.stubEnv("GEMINI_API_KEY", "k");
        vi.useFakeTimers();
        const f = vi.fn()
            .mockResolvedValueOnce(new Response("{}", { status: 503 }))
            .mockResolvedValueOnce(new Response(JSON.stringify(completion('{"answer":"ok","n":1}')), { status: 200 }));
        const promise = ask(f as unknown as typeof fetch);
        await vi.runAllTimersAsync();
        await expect(promise).resolves.toEqual({ answer: "ok", n: 1 });
        expect(f).toHaveBeenCalledTimes(2);
    });

    it("gives up after the retries with a friendly busy message", async () => {
        vi.stubEnv("GEMINI_API_KEY", "k");
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.useFakeTimers();
        const f = vi.fn(async () => new Response("{}", { status: 503 }));
        const promise = ask(f as unknown as typeof fetch).catch((e) => e as LlmError);
        await vi.runAllTimersAsync();
        const err = await promise;
        expect(err.status).toBe(503);
        expect(err.message).toContain("busy");
        expect(f).toHaveBeenCalledTimes(3);
    });

    it("does not retry client errors", async () => {
        vi.stubEnv("GEMINI_API_KEY", "k");
        vi.spyOn(console, "error").mockImplementation(() => {});
        const f = vi.fn(async () => new Response("{}", { status: 400 }));
        await expect(ask(f as unknown as typeof fetch)).rejects.toMatchObject({ status: 502 });
        expect(f).toHaveBeenCalledTimes(1);
    });

    it("maps a content filter stop to a decline", async () => {
        vi.stubEnv("GEMINI_API_KEY", "k");
        await expect(ask(reply(completion("", "content_filter")))).rejects.toMatchObject({ status: 422 });
    });
});

"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";

const TOKEN_KEY = "token";

export function getToken(): string | null {
    if (typeof window === "undefined") return null;
    return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
    localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
    localStorage.removeItem(TOKEN_KEY);
}

/** The user id inside our JWT, used to ignore the echo of our own edits. */
export function getUserId(): string | null {
    const token = getToken();
    if (!token) return null;
    try {
        const payload = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
        return JSON.parse(atob(payload)).userId ?? null;
    } catch {
        return null;
    }
}

/** Only follow same-site relative paths from ?next= so it cannot redirect off-site. */
export function safeNext(next: string | null | undefined, fallback = "/dashboard"): string {
    if (next && next.startsWith("/") && !next.startsWith("//")) return next;
    return fallback;
}

/**
 * Gate for pages that need a login. Sends visitors without a token to the
 * login page and brings them back afterwards. `ready` is false until the check
 * has run, so pages never flash content to signed-out visitors.
 */
export function useRequireAuth() {
    const router = useRouter();
    const pathname = usePathname();
    const [ready, setReady] = useState(false);

    useEffect(() => {
        if (!getToken()) {
            router.replace(`/login?next=${encodeURIComponent(pathname)}`);
            return;
        }
        setReady(true);
    }, [router, pathname]);

    return ready;
}

/** Turn whatever the API returned into a single readable message. */
export function errorText(data: unknown, fallback: string): string {
    const message = (data as { message?: unknown } | undefined)?.message;
    if (typeof message === "string") return message;
    if (message && typeof message === "object") {
        const first = Object.values(message as Record<string, unknown>).flat()[0];
        if (typeof first === "string") return first;
    }
    return fallback;
}

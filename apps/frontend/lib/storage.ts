"use client";

import { useSyncExternalStore } from "react";

// localStorage only fires "storage" events in OTHER tabs, so changes made in
// this tab announce themselves with their own event.
const CHANGE_EVENT = "scribble-storage";

function subscribe(callback: () => void) {
    window.addEventListener("storage", callback);
    window.addEventListener(CHANGE_EVENT, callback);
    return () => {
        window.removeEventListener("storage", callback);
        window.removeEventListener(CHANGE_EVENT, callback);
    };
}

export function readStorage(key: string): string | null {
    if (typeof window === "undefined") return null;
    return localStorage.getItem(key);
}

export function writeStorage(key: string, value: string | null) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** A localStorage value as React state. It is null on the server and during hydration. */
export function useStorage(key: string): string | null {
    return useSyncExternalStore(subscribe, () => readStorage(key), () => null);
}

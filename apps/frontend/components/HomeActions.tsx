"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { clearToken, getToken } from "../lib/auth";

/**
 * The homepage buttons depend on whether you are signed in, which only the
 * browser knows, so they live in a small client component. Signed-out visitors
 * are sent to sign up first instead of an empty dashboard.
 */
export function useLoggedIn() {
    const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
    useEffect(() => setLoggedIn(!!getToken()), []);
    return [loggedIn, setLoggedIn] as const;
}

export function NavActions() {
    const [loggedIn, setLoggedIn] = useLoggedIn();
    const router = useRouter();

    if (loggedIn) {
        return (
            <div className="flex items-center gap-4">
                <Link href="/dashboard" className="px-5 py-2 rounded-full bg-purple-500 hover:bg-purple-600 transition text-sm font-medium">
                    My boards
                </Link>
                <button
                    onClick={() => { clearToken(); setLoggedIn(false); router.refresh(); }}
                    className="px-5 py-2 rounded-full border border-slate-700 hover:bg-slate-800 transition text-sm"
                >
                    Sign out
                </button>
            </div>
        );
    }

    return (
        <div className="flex items-center gap-4">
            <Link href="/login" className="px-5 py-2 rounded-full border border-slate-700 hover:bg-slate-800 transition text-sm">
                Login
            </Link>
            <Link href="/signup" className="px-5 py-2 rounded-full bg-purple-500 hover:bg-purple-600 transition text-sm font-medium">
                Sign Up
            </Link>
        </div>
    );
}

export function StartDrawingButton() {
    const [loggedIn] = useLoggedIn();
    return (
        <Link
            href={loggedIn ? "/dashboard" : "/signup"}
            className="px-8 py-4 bg-gradient-to-r from-purple-500 to-indigo-600 rounded-full hover:from-purple-600 hover:to-indigo-700 font-semibold text-white shadow-xl shadow-purple-500/20 transition-all hover:scale-[1.05] active:scale-[0.95]"
        >
            {loggedIn ? "Open my boards" : "Start Drawing"}
        </Link>
    );
}

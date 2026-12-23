"use client";

import { useEffect, useState } from "react";
import axios from "axios";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { HTTP_BACKEND } from "../config";
import { errorText, getToken, safeNext, setToken } from "../lib/auth";

const inputClass =
  "bg-slate-900/40 border border-slate-800/80 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-1 focus:ring-purple-500/60 transition-all placeholder:text-slate-600";

export default function AuthCard({
  title,
  buttonText,
  isSignup,
}: {
  title: string;
  buttonText: string;
  isSignup: boolean;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const nextQuery = params.get("next") ? `?next=${encodeURIComponent(params.get("next")!)}` : "";

  // Someone who is already signed in has no business on the login page.
  useEffect(() => {
    if (getToken()) router.replace(next);
  }, [router, next]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      if (isSignup) {
        await axios.post(`${HTTP_BACKEND}/signup`, { email, password, name });
      }
      // Signup does not return a token, so sign in straight away rather than
      // making the new user type their details a second time.
      const response = await axios.post(`${HTTP_BACKEND}/signin`, { email, password });
      setToken(response.data.token);
      router.replace(next);
    } catch (err) {
      setError(
        axios.isAxiosError(err) && err.response
          ? errorText(err.response.data, "Something went wrong. Please try again.")
          : "Could not reach the server. Check your connection and try again."
      );
      setLoading(false);
    }
  };

  return (
    <div className="w-full max-w-[360px] bg-[#0a0f1d]/90 backdrop-blur-xl border border-slate-800/50 rounded-2xl p-6 shadow-2xl">
      <Link href="/" className="block text-center text-xs font-semibold tracking-[0.25em] uppercase text-slate-500 hover:text-purple-400 transition-colors mb-3">
        Scribble
      </Link>
      <h2 className="text-xl font-bold text-white mb-5 text-center tracking-tight">{title}</h2>

      <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
        {isSignup && (
          <input
            type="text"
            placeholder="Name"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
            required
          />
        )}

        <input
          type="email"
          placeholder="Email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={inputClass}
          required
        />

        <input
          type="password"
          placeholder={isSignup ? "Password (6 to 20 characters)" : "Password"}
          autoComplete={isSignup ? "new-password" : "current-password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputClass}
          minLength={6}
          maxLength={20}
          required
        />

        {error && (
          <p role="alert" className="text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="mt-1 bg-purple-600 hover:bg-purple-500 disabled:opacity-60 transition-all rounded-lg py-2.5 text-sm font-bold text-white shadow-md active:scale-[0.98] flex items-center justify-center gap-2"
        >
          {loading && <Loader2 className="w-4 h-4 animate-spin" />}
          {loading ? "Please wait" : buttonText}
        </button>
      </form>

      <p className="mt-5 text-center text-xs text-slate-500">
        {isSignup ? "Already have an account?" : "New to Scribble?"}{" "}
        <Link
          href={`${isSignup ? "/login" : "/signup"}${nextQuery}`}
          className="text-purple-400 hover:text-purple-300 font-medium"
        >
          {isSignup ? "Log in" : "Create an account"}
        </Link>
      </p>
    </div>
  );
}

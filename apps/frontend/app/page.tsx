import Link from "next/link";
import { NavActions, StartDrawingButton } from "../components/HomeActions";

export default function Home() {
  return (
    <div className="min-h-screen w-full bg-[#020617] relative">

      {/* Fixed Dark Sphere Grid Background */}
      <div
        className="fixed inset-0 z-0"
        style={{
          background: "#020617",
          backgroundImage: `
            linear-gradient(to right, rgba(71,85,105,0.3) 1px, transparent 1px),
            linear-gradient(to bottom, rgba(71,85,105,0.3) 1px, transparent 1px),
            radial-gradient(circle at 50% 50%, rgba(139,92,246,0.15) 0%, transparent 70%)
          `,
          backgroundSize: "32px 32px, 32px 32px, 100% 100%",
        }}
      />

      {/* Page Content */}
      <div className="relative z-10 text-white">

        {/* Navbar */}
        <nav className="flex items-center justify-between px-10 py-6">
        <h1 className="text-2xl font-bold">Scribble</h1>

  <NavActions />
</nav>

        {/* Hero Section */}
        <section className="flex flex-col items-center text-center px-6 pt-16 pb-12 md:pt-24">
          <span className="inline-flex items-center gap-2 rounded-full border border-purple-500/30 bg-purple-500/10 px-3 py-1 text-xs font-medium text-purple-300">
            <span className="h-1.5 w-1.5 rounded-full bg-purple-400" />
            Real-time whiteboard with built-in AI
          </span>

          <h1 className="mt-6 text-4xl md:text-6xl font-bold max-w-4xl leading-[1.1] tracking-tight">
            Sketch ideas together,
            <span className="bg-gradient-to-r from-purple-400 to-fuchsia-400 bg-clip-text text-transparent"> let AI draw the boring parts</span>
          </h1>

          <p className="mt-6 text-slate-400 max-w-2xl text-lg leading-relaxed">
            A hand-drawn style whiteboard your whole team can use at once. Describe a
            diagram in a sentence and watch it appear, then tweak it by hand.
          </p>

          <div className="flex flex-wrap justify-center gap-4 mt-10">
            <StartDrawingButton />
            <a href="#features" className="rounded-full border border-slate-700 px-6 py-3 text-sm font-semibold text-slate-300 hover:border-slate-500 hover:text-white transition">
              See what it can do
            </a>
          </div>
        </section>

        {/* Product preview */}
        <section className="px-6 pb-24">
          <div className="max-w-4xl mx-auto rounded-2xl border border-slate-700/60 bg-white shadow-[0_30px_80px_-20px_rgba(139,92,246,0.45)] overflow-hidden">
            <div className="flex items-center gap-1.5 px-4 py-3 border-b border-slate-200 bg-slate-50">
              <span className="h-2.5 w-2.5 rounded-full bg-red-300" />
              <span className="h-2.5 w-2.5 rounded-full bg-amber-300" />
              <span className="h-2.5 w-2.5 rounded-full bg-green-300" />
              <span className="mx-auto rounded-md bg-white border border-slate-200 px-10 py-0.5 text-[11px] text-slate-400">scribble / product-launch</span>
            </div>
            <svg viewBox="0 0 800 340" className="w-full h-auto block" role="img" aria-label="A flow diagram drawn on the canvas">
              <defs>
                <marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M1 1 L9 5 L1 9" fill="none" stroke="#1e1e1e" strokeWidth="1.6" strokeLinecap="round" />
                </marker>
              </defs>
              <g fill="none" stroke="#1e1e1e" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M62 152 C64 118 150 112 176 124 C206 140 200 196 168 206 C128 218 60 196 62 152 Z" fill="#b2f2bb" fillOpacity=".55" />
                <path d="M258 118 L420 121 L418 208 L260 205 Z" fill="#a5d8ff" fillOpacity=".55" />
                <path d="M520 100 L612 162 L520 226 L430 164 Z" transform="translate(40 -8)" fill="#ffec99" fillOpacity=".7" />
                <path d="M650 132 L748 134 L746 202 L652 200 Z" transform="translate(2 12)" />
                <path d="M200 164 C220 163 240 165 256 163" markerEnd="url(#ah)" />
                <path d="M422 166 C444 164 462 166 480 165" markerEnd="url(#ah)" />
                <path d="M640 166 C650 167 656 166 664 168" markerEnd="url(#ah)" />
                <path d="M556 238 C560 270 520 290 440 288 C380 286 330 292 300 262" strokeDasharray="6 6" stroke="#9ca3af" markerEnd="url(#ah)" />
              </g>
              <g fontFamily="var(--font-hand), cursive" fontSize="26" fill="#1e1e1e" textAnchor="middle">
                <text x="120" y="172">Idea</text>
                <text x="340" y="172">Design</text>
                <text x="570" y="172">Ship?</text>
                <text x="702" y="182">Launch</text>
                <text x="470" y="316" fill="#6b7280" fontSize="22">not yet, iterate</text>
              </g>
              <g>
                <rect x="40" y="40" width="190" height="34" rx="17" fill="#f3e8ff" stroke="#a855f7" strokeDasharray="5 4" />
                <text x="135" y="62" textAnchor="middle" fontSize="13" fill="#7e22ce" fontFamily="sans-serif">AI: &quot;product launch flow&quot;</text>
              </g>
            </svg>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="px-6 md:px-10 pb-28 scroll-mt-8">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold">Everything you need to think visually</h2>
            <p className="mt-3 text-slate-400">Fast to start, pleasant to use, and hard to lose your work in.</p>
          </div>
          <div className="max-w-6xl mx-auto grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {[
              ["AI diagrams", "Type what you want, like a login flow with three steps, and preview the result before it touches the board."],
              ["Clean up sketches", "Rough rectangles and arrows are recognised and snapped into tidy shapes, with your scribbles left alone."],
              ["Live collaboration", "Everyone sees every move, resize and edit the moment it happens. Drop back in and the board is just as you left it."],
              ["Infinite canvas", "Pan, zoom and fit everything to screen. The camera even remembers where you were."],
              ["Feels hand drawn", "Sloppiness, fills, colours and a handwriting font give diagrams a friendly sketch look."],
              ["Built for speed", "One key per tool, undo and redo, duplicate, nudge, dark mode and PNG export."],
            ].map(([title, text]) => (
              <div key={title} className="p-6 border border-slate-800 rounded-2xl bg-slate-900/40 backdrop-blur hover:border-purple-500/40 transition-colors">
                <h3 className="text-lg font-semibold mb-2">{title}</h3>
                <p className="text-slate-400 text-sm leading-relaxed">{text}</p>
              </div>
            ))}
          </div>
        </section>

       <footer className="border-t border-slate-800 bg-[#020617]/60 backdrop-blur">
  <div className="max-w-7xl mx-auto px-6 py-16">

    {/* Top Grid */}
    <div className="grid grid-cols-1 md:grid-cols-4 gap-10">

      {/* Brand */}
      <div>
        <h2 className="text-xl font-semibold text-white mb-4">Scribble</h2>
        <p className="text-slate-400 text-sm leading-relaxed">
          A collaborative whiteboard with built-in AI. Sketch ideas, design
          diagrams and brainstorm visually with your team.
        </p>

        {/* Social Icons */}
        <div className="flex gap-4 mt-6">

          {/* Github */}
          <a
            href="https://github.com/Navyasree-ulava/Scribble/"
            target="_blank"
            className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 transition"
          >
            <svg className="w-5 h-5 text-slate-300" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.1 3.29 9.43 7.86 10.96.57.1.78-.25.78-.55 0-.27-.01-.98-.02-1.93-3.2.7-3.87-1.54-3.87-1.54-.52-1.34-1.27-1.7-1.27-1.7-1.04-.71.08-.7.08-.7 1.15.08 1.75 1.18 1.75 1.18 1.02 1.74 2.67 1.24 3.32.95.1-.74.4-1.24.72-1.52-2.55-.29-5.23-1.27-5.23-5.66 0-1.25.45-2.27 1.18-3.07-.12-.29-.51-1.47.11-3.06 0 0 .96-.31 3.15 1.17a10.9 10.9 0 012.87-.39c.97 0 1.94.13 2.87.39 2.19-1.48 3.15-1.17 3.15-1.17.62 1.59.23 2.77.11 3.06.73.8 1.18 1.82 1.18 3.07 0 4.4-2.68 5.36-5.24 5.65.41.35.78 1.04.78 2.1 0 1.52-.01 2.75-.01 3.12 0 .3.21.66.79.55A11.51 11.51 0 0023.5 12C23.5 5.65 18.35.5 12 .5z"/>
            </svg>
          </a>

          {/* LinkedIn */}
          <a
            href="https://www.linkedin.com/in/navya-sree-ulava/"
            target="_blank"
            className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 transition"
          >
            <svg className="w-5 h-5 text-slate-300" fill="currentColor" viewBox="0 0 24 24">
              <path d="M4.98 3.5C4.98 4.88 3.87 6 2.49 6S0 4.88 0 3.5 1.11 1 2.49 1 4.98 2.12 4.98 3.5zM.5 8h4v15h-4V8zm7.5 0h3.83v2.05h.05c.53-1 1.82-2.05 3.75-2.05 4.01 0 4.75 2.64 4.75 6.07V23h-4v-7.72c0-1.84-.03-4.21-2.56-4.21-2.56 0-2.96 2-2.96 4.07V23h-4V8z"/>
            </svg>
          </a>

        </div>
      </div>

      {/* Product */}
      <div>
        <h3 className="text-white font-medium mb-4">Product</h3>
        <ul className="space-y-2 text-slate-400 text-sm">
          <li><a href="#features" className="hover:text-white">Features</a></li>
          <li><Link href="/signup" className="hover:text-white">Create an account</Link></li>
          <li><Link href="/login" className="hover:text-white">Log in</Link></li>
        </ul>
      </div>

      {/* Resources */}
      <div>
        <h3 className="text-white font-medium mb-4">Resources</h3>
        <ul className="space-y-2 text-slate-400 text-sm">
          <li><a href="https://github.com/Navyasree-ulava/Scribble#readme" target="_blank" className="hover:text-white">Documentation</a></li>
          <li><a href="https://github.com/Navyasree-ulava/Scribble" target="_blank" className="hover:text-white">GitHub</a></li>
        </ul>
      </div>

      {/* Developer */}
      <div>
        <h3 className="text-white font-medium mb-4">Developer</h3>
        <ul className="space-y-2 text-slate-400 text-sm">
          <li>Developed by Navya</li>
          <li>Next.js, WebSockets and Gemini</li>
          <li>Open Source Project</li>
        </ul>
      </div>

    </div>

    {/* Bottom */}
    <div className="border-t border-slate-800 mt-12 pt-6 flex flex-col md:flex-row items-center justify-between text-sm text-slate-500">
      <p>© {new Date().getFullYear()} Scribble. All rights reserved.</p>
      <p>Built with ❤️ by Navya</p>
    </div>

  </div>
</footer>

      </div>
    </div>
  );
}
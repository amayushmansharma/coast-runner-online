<!-- loom-skill-version: 2.7.0 -->
# SKILL: Writing & Editing Loom Apps (v2.6.0 — Editorial Bricks + Prompt-Driven Cinema 3D + Pure `.loom` Guide)

> **Low-token rule:** Read ONLY this core guide first, then open the **one** topic file you need under `skills/`:
> - **`skills/art-direction.md`** — **124,800+ Design Space + 8 Universal Editorial Bricks** (`Genesys` + `DENTAX`)
> - **`skills/3d.md`** — Parameterized Raymarched 3D Shaders (`data-loom-shader3d` + brand colors/seed), `globe3d`, `scene3d` (`.glb`)
> - **`skills/motion.md`** — Unified 60fps Motion Kernel, Scroll-Cinema Stage, 12 Signature Interactions & `data-loom-art`
> - **`skills/campaign.md`** — Brand sites, microsites & Exact Reference cloning (NO repeated skeleton!)
> - **`skills/saas.md`** — `pure: true` dashboards, `data`, `rule`, `fn`, `action`, `auth`, `connect api`, `room`
> - **`skills/game.md`** — Bespoke `game src("games/...")`, Micro Game Kit, shells & presets

## Core Golden Workflow (Run `loom spec` First!)
1. **Never read all `.loom` files first.** Run `loom brief . --zoom 0` (then `--zoom 2 --focus <Name>`).
2. **NEVER MIX MODE 1 & MODE 2:**
   - **Mode 1 — Original Prompt (no reference image):** Run `loom spec "<user prompt>" --dir .` FIRST and obey `.loom-spec.json` (`palette`, `fonts`, `architecture`, `shader.enabled`, `shader.preset`, `shader.color1/color2/bg/seed`, plus `v2.6.0` editorial bricks).
   - **Mode 2 — Reference Image + *"exact same"* (ZERO-CREATIVITY MODE):** Run `loom spec "<user prompt>" --reference --dir .` (locks `route: "exact-reference"` and `shader.enabled: false`). Use `canvas { raw: true }` with **zero** Loom default theme/preset CSS, do **NOT** invent extra sections or inject shaders/bricks not in the screenshot, and build **one section at a time** verifying with `loom diff <ref.png> . --scroll <px>`.
   - **Never force a 3D shader when `shader.enabled` is `false`.**
   - **Never ship default uncolored `chrome-metaballs`:** whenever `data-loom-shader3d` IS used, you MUST pass `data-loom-color1`, `data-loom-color2`, `data-loom-bg`, and `data-loom-seed` (`AV020` warns otherwise).
   - **Visual-Role Slot Discipline (`v2.7.0` / `AV022`):** Obey `visualRoles` and `density` in `.loom-spec.json` (`grounded-scene` vs `cutout` vs `portrait` vs `lifestyle-mood`). **Never** put `filter: drop-shadow` on a `mix-blend-mode` element (breaks Chrome blending and creates oval halos), **never** reuse the same hero image 3+ times across sections, and inspect **all 5 scroll stops** (`desktop-0.png`, `desktop-25.png`, `desktop-50.png`, `desktop-75.png`, `desktop-100.png` + `mobile.png`).
3. **STRICT LANGUAGE LOCK (Zero React/Vite/Next/JSX/TSX):** Everything MUST compile and run through Loom (`loom dev`, `loom check`, `loom build`).
4. **CHOOSE THE RIGHT MODE (CRITICAL):**
   - **Creative Websites, Brand Campaigns, Portfolios, 3D Launches & Reference Clones:** ALWAYS omit `pure: true` and use **`canvas { raw: true from: "design/landing.html" css_from: "design/landing.css" }`** + `widgets/*.js` + `assets/` + **`v2.5.2` Cinema/Motion/Art engines**! **NEVER** reuse the old `sticky_nav → marquee → steps → quiz → faq` skeleton OR add SaaS metric stat-boxes on brand hero sections.
   - **SaaS Interiors, Dashboards, Admin Panels, CRMs & CRUD (or explicit `"pure .loom only"`):** Use 100% Pure `.loom` (`pure: true` + `view {}`) for minimal tokens & instant reactive expressions.
5. **Always verify visually before finishing:**
   ```bash
   loom spec "<prompt>" --dir .                 # lock prompt-driven .loom-spec.json (palette, world, shader seed)
   loom check . --live --critique              # Chrome render + desktop.png, desktop-mid.png, mobile.png
   loom diff <ref.png> . --scroll <px>         # section-by-section reference diff
   loom storyboard ref.mp4 --frames 12         # extract keyframes + .loom-ref/palette.txt
   loom asset "<prompt>" --out assets/hero.png # crisp 1024px+ PNG artwork (never crop tiny tiles!)
   loom dev .                                  # hot-reload dev server
   loom build . --static --out ./submit        # exports clean static bundle
   ```

## Default Creative Website Example (`v2.5.2` — `canvas { raw: true }` + Brand-Tinted 3D)
```loom
app SolarisSite {
  title: "Solaris"
  target: web
  auth: disabled
}
theme { mode: dark font: "Inter" heading_font: "Syne" accent: "#7dd3fc" surface: "#060b14" bg: "#04070e" radius: 20 }

page Home "/" {
  access: public
  title: "Solaris"
  uses: []
  canvas {
    from: "design/landing.html"
    css_from: "design/landing.css"
    raw: true
  }
}
```
Use Loom's **built-in zero-dep, tree-shaken `v2.5.2` engines** directly in `design/landing.html`:
- **Parameterized Raymarched 3D Shaders (only when `.loom-spec.json` sets `shader.enabled: true`):**
  `<div data-loom-shader3d="<preset>" data-loom-color1="#..." data-loom-color2="#..." data-loom-bg="#..." data-loom-seed="<unique>" data-shader-irid="0.22" data-shader-specular="1.2"></div>`
  *(Presets: `obsidian-monolith` | `crystal-torus` | `volumetric-godrays` | `fluid-aura` | `chrome-metaballs`)*
- **Continuous Scroll-Cinema Stage:** `<section data-loom-cinema-stage><div class="loom-cinema-viewport">...3D world + floating [data-loom-chapter] acts...</div></section>`
- **12 Signature 60fps Interactions:** `data-loom-pin`, `data-loom-split`, `data-loom-scramble`, `data-loom-velocity`, `data-loom-zoom`, `data-loom-shift`, `data-loom-tilt`, `data-loom-liquid`, `data-loom-parallax`, `data-loom-magnetic`, `data-loom-reveal`, `window.LoomMotion.morph(fn)`
- **8 Retina Procedural Art Generators:** `<div data-loom-art="topo|halftone|wire-globe|caustic|grid-warp|oscilloscope|starfield|silk" data-art-color="#..."></div>`
- **8 Universal Editorial Bricks (`v2.6.0`, decoded from `Genesys` + `DENTAX` — zero image-server dependency!):**
  - `data-loom-ghost="WORD"` — giant low-opacity watermark display typography behind sections
  - `data-loom-stage="full|right|center|left"` — staggered gallery rhythm + radial spotlight
  - `data-loom-subject="multiply|screen"` + `data-loom-mask="radial|vertical"` — seamless cutout blending
  - `data-loom-reticle="3"` + `.loom-callout-pill` — auto-generated concentric target rings & crosshair SVG
  - `.loom-stagger-grid` — offset 2-column process cards (`01/03` left, `02/04` dropped `56px` right)
  - `data-loom-index-table` (`.loom-it-row` + `.loom-it-detail`) & `.loom-pillars` — hairline `01..04` tables & horizontal pillars (replaces card-box spam!)
  - `.loom-inline-bar` — single-row `1fr 1fr 1fr auto` pill consultation/lead form
  - `data-loom-eclipse` + `.loom-baseline` + `.loom-mega-footer` — horizon glow arc, glowing dot divider & wordmark footer
- **Visual Fallback Chain (if image APIs return `503`):** `user assets/` → `stock photo` → `local GPU data-loom-shader3d / data-loom-art` → `typography-led editorial`. **NEVER** use fake 2-letter initial avatars (`EV`, `MC`, `DR` — flagged by `AV021`) or empty colored-square logos!
- **Media & Quality Rules:** **NEVER** crop blurry low-res thumbnails out of reference screenshots (`AV019` flags `< 600px` wide images). Put crisp `1024px+` PNG/WebP art in `assets/` when showing literal real-world subjects (`AV018`). After `loom check . --live --critique`, visually inspect `desktop.png`, `desktop-mid.png`, and `mobile.png`.

## Minimal Pure `.loom` Example (For SaaS, Dashboards & CRUD)
```loom
app MyApp {
  title: "My App"
  target: web
  auth: disabled
  pure: true
}
theme { mode: dark font: "system-ui" accent: "#6366f1" surface: "#09090b" }

page Home "/" {
  access: public
  title: "Home"
  uses: []
  view {
    state tab = "all"
    col pad(28) gap(20) max(1040) {
      row justify("between") align("center") wrap {
        heading "Hello Loom" size(32)
        badge "v2.5.1" pill color("#a5b4fc")
      }
      row gap(8) {
        button "All" on_click(set(tab, "all"))
        button "Pro" on_click(set(tab, "pro"))
      }
      grid cols(2) gap(16) {
        box pad(20) radius(14) bg("#111827") border("#1e293b") show_if(tab != "pro") {
          heading "Card" size(18)
          text "Reactive UI with zero HTML/CSS/JS." muted
        }
      }
      link "Open App →" target("/app") primary
    }
  }
}
```
- **Reactive expressions & tokens:** `on_click(set(qty, qty + 1))`, `{{ qty * price }}`, `{{ round(scroll * 100) }}%`, `design_system { mode: ... bg: ... surface: ... accent: ... scale: editorial }`, `variant("primary|outline|ghost|danger|subtle|elevated")`.
- **Master Kits (optional teammate sites):** `loom master save <id> --dir . --raw`, `loom master search "<idea>"`, `loom master use <id>`.
- **Zero-CDN tip:** Using `font: "system-ui"` emits zero Google Fonts `<link>` tags.
- **No semicolons `;`** inside `.loom` blocks.

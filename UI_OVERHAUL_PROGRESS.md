# Sprintora UI/UX overhaul: progress

Frontend-only redesign on shadcn/ui, Tailwind CSS v4, GSAP and Lenis. The WebRTC layer, signaling, transfer
engine, chat transport and server were not changed. Every component reads real state from `SessionManager`.

## Phase 1: Repository inspection (done)

- **Stack:** Vite 5, React 18.3, TypeScript, SWC. There was no Tailwind and no component library: styling was one
  hand-written `src/styles/app.css` (orange palette, remotely loaded demo fonts), with no theme switching.
- **State:** `SessionManager` (`src/session/`) is an external store. Components subscribe to slices with
  `useAppState(selector)` (`useSyncExternalStore`), so transfer progress ticks don't re-render chat. Binary data
  never enters React state.
- **Features found and kept:**
  - **Identity:** signaling status, server-assigned peer ID, copy ID and invite link (`?connect=` pre-fill).
  - **Requests:** outgoing request with cancel; incoming request consent dialog.
  - **Session:** phases (negotiating, connected, reconnecting, failed, closed) with setup steps read from ICE and
    channel state; route (LAN, NAT, TURN) with round-trip time; diagnostics; end, reconnect and dismiss.
  - **Files:** window-wide drag and drop, multiple files, accept / "Save to…" / decline, accept all, cancel,
    save, remove; progress, speed, ETA, verification state, retries, storage capability warnings.
  - **Chat:** delivery receipts (sending, sent, delivered, failed), Enter to send, Shift+Enter for a new line,
    stick-to-bottom scrolling.
  - **Notices:** auto-expiring, owned by the manager.
  - **Unsupported environments:** a blocker screen.
- **Test hooks:** the E2E suites depend on `data-testid`s, `.bubble`, `.error-text`, `.notice` and some visible
  strings ("Connected", "Direct connection", "Relayed via TURN"). All are preserved.

## Phase 2: Design system (done)

- **Tailwind:** v4 through `@tailwindcss/vite`. There is no `tailwind.config`; tokens live in
  `src/styles/globals.css`.
- **shadcn/ui:** `components.json` (new-york, CSS variables, lucide). Components were added with the shadcn CLI
  and then corrected (see Issues).
- **Tokens:** Sprintora's original orange scale (`--sprint-50` … `--sprint-950`, accent `#f96707`) maps onto the
  shadcn semantic variables (`--background`, `--card`, `--popover`, `--primary`, `--muted-foreground`,
  `--border`, `--ring`, and the rest). The brief's violet palette was used at first and replaced at the
  owner's request.
  - **Extra semantic variables:** `--success`, `--warning`, `--destructive` (error), `--elevated`, `--sidebar`,
    `--subtle-foreground`, `--progress`, `--progress-track`, `--progress-complete`, `--status-online`,
    `--status-pending`, `--status-offline`.
  - **No hard-coded colors:** components never use hex values.
- **Themes:** dark (default; warm browns derived from the orange scale), light (the original colours: cream
  `#fdf3e6` background, white surfaces, brown text, orange accent) and system. The store is
  `src/lib/theme.ts`; the choice persists in `localStorage` and system mode follows `prefers-color-scheme` live.
  - **Dark by default:** applies unless `<html>` has `.light`, so the first paint is dark.
  - **`dark:` variant:** redefined to follow the same rule.
- **Typography:** Inter Variable (UI) and JetBrains Mono Variable (IDs, technical values), both bundled through
  Fontsource, so no third-party font host is needed. Sizes are 11 to 17 px, with tabular numbers for changing
  figures.

## Phase 3: Component foundation (done)

- `components/common.tsx`: `StatusDot`, `SectionLabel`, `PanelHeader`, `IconAction` (an icon button that always
  has a tooltip and an accessible name), `EmptyState`.
- **shadcn components in use:** Button, Input, Textarea, Badge, Tooltip, AlertDialog, DropdownMenu, Separator,
  Progress, Skeleton, Tabs, Sonner.
- **Not used:** Card, Dialog, Popover, Select, Sheet and Switch had no job in this interface; ScrollArea was added,
  then removed unused (see Phase 5). Lucide is the only icon set; the old hand-drawn SVG icons are gone.

## Phase 4: Main layout (done)

| Area | Component | Notes |
|---|---|---|
| Header | `AppHeader.tsx` | Brand, tagline (md+), server status (Connecting, Online, Reconnecting, Server unavailable) with tooltip detail and server error text, theme menu |
| Your ID | `IdentitySection.tsx` | Monospace ID, copy with icon and tooltip feedback, invite-link button, skeleton while waiting, error state when the server is unreachable, clipboard-blocked fallback text |
| Connect | `ConnectSection.tsx` | Validation after blur with `aria-invalid` and a hint, disabled until the server is online, Enter submits, a waiting state with cancel |
| Session | `SessionSection.tsx` | Phase badge, real setup steps, reconnect notice, route card, encryption note, end / reconnect / dismiss, collapsible diagnostics |
| Files | `FilesPanel.tsx`, `TransferRow.tsx` | Empty state before connecting; drop zone with hover and drag-over states; "In progress" and "History" groups; rows show file type, direction, peer, size, real progress, speed, ETA, status and actions |
| Chat | `ChatPanel.tsx` | Sender headers grouped by consecutive sender (or a 5-minute gap) with timestamps, bubbles for each side, delivery state including "Not delivered", empty states, auto-growing input |
| Requests | `IncomingRequestDialog.tsx` | shadcn AlertDialog |
| Notices | `NoticeToasts.tsx` | Sonner toasts. The manager still owns expiry, and closing a toast dismisses the notice |

## Phase 5: Interaction design (done)

- **GSAP** (`@gsap/react` `useGSAP`: scoped, reverted on unmount). It never runs on progress ticks or stats
  refreshes; the progress bar moves with a CSS `transform` transition. Animations:
  - **First load:** the header, then the columns in a light stagger.
  - **Server status:** a short fade when the status changes.
  - **Connect:** a cross-fade between the form and the waiting state.
  - **Session:** an entrance on each phase change, a badge pop on connect and a nudge on failure.
  - **Transfer rows:** entrance, a status pop on completion, a nudge on failure, and an exit before removal.
  - **Chat:** new messages only. History does not re-animate.
- **Overlapping tweens:** state-change animations use `fromTo` with explicit end values, so an interrupted tween
  cannot leave an element half faded.
- **Reduced motion:** honoured by `reducedMotion()` checks and a global CSS override.
- **Lenis** (`src/lib/motion.ts`) smooths wheel scrolling of the page only.
  - **Desktop and tablet:** the layout fits the viewport and each panel scrolls on its own, so Lenis has no
    effect there.
  - **Nested scrolling:** the scrolling panels carry `data-lenis-prevent` and keep native scrolling.
  - **Touch and frame loop:** touch scrolling stays native. Lenis runs on GSAP's ticker, so there is one
    animation-frame loop.
  - **Dialogs and reduced motion:** Lenis pauses while the request dialog is open and is off entirely with
    reduced motion.
  - **No ScrollTrigger:** not used.
- **Native scrollers, not ScrollArea:** stick-to-bottom chat and `data-lenis-prevent` are simpler on a native
  scroller.

## Phase 6: Responsive design (done)

- **lg (≥1024 px) and up:** three columns (296 / fluid / 340 px; 320 / fluid / 380 px from xl). Files gets the
  remaining width.
- **md (768–1023 px):** a sidebar plus a Files/Chat tab bar with an unread badge on Chat. Both panels stay
  mounted, so switching tabs never loses state.
- **Below md:** stacked. Identity and session come first, then the tabs; the active panel fills the screen height,
  so the chat input stays reachable. The header is sticky and toasts sit below it.
- **Verified with screenshots:** 1440×900, 900×1100 and 390×844. No horizontal overflow at 390 px.

## Phase 7: Testing (done)

- `npm run typecheck`, `npm run lint` and `npm test` (87 unit tests) pass. The production build passes.
- **E2E (`npm run test:e2e`):** the existing suites pass unchanged against the new UI. That covers consent,
  transfers verified by SHA-256, Chromium↔Firefox, the TURN relay, chat, cancel and decline.
- **New `e2e/ui.spec.ts`:** themes (default, light, system following emulated media, persistence after reload);
  copying the ID and invite link, read back from the clipboard; invalid-ID feedback; window-wide drag and drop
  producing a real offer; Shift+Enter versus Enter; chat scrolling independently of the page with Lenis active.
- **Screenshot pass:** dark and light, desktop, tablet and mobile, with a live connected session. No console
  errors.
- **Performance with the new UI:** a 1 GB transfer ran at 32.2 MB/s with zero long tasks on the receiving tab,
  max timer drift 7 ms, and JS heap peaks of 7 MB (sender) and 10 MB (receiver). The redesign doesn't slow
  transfers.

## Issues found

1. **Unrelated npm packages from the shadcn CLI:** it installed an npm package named `cn` (it misread the `utils`
   alias, and every component imported `cn` from `"cn"`) plus `next-themes`. Both were removed; components import
   `@/lib/utils`, and Sonner reads the app's own theme store.
2. **shadcn templates assume React 19:** `Button` did not forward refs, and on React 18 that silently breaks
   every Radix `asChild` trigger. Tooltips and menus rendered at `translate(0, -200%)` and never got positioned.
   `Button` now uses `forwardRef`.
3. **Half-faded session block:** GSAP `from()` tweens interrupted by fast phase changes left it partly
   transparent. Fixed with `fromTo`.
4. **Chat scroll position on mobile:** messages that arrived while the Chat tab was hidden left the list at the
   top. A ResizeObserver now re-pins it to the newest message when it becomes visible.
5. **Content security policy:** `vercel.json` needed `style-src 'unsafe-inline'`, because Sonner and the Radix
   scroll lock insert `<style>` elements. Fonts are now `font-src 'self'`. Scripts are still `'self'` only.
6. **Bundle size:** the JS bundle is about 546 KB (178 KB gzipped), which triggers Vite's 500 KB warning. GSAP,
   Radix and Sonner account for most of the growth. Not split further yet.

## Limitations (stated, not faked)

- **No pause:** the transfer engine has no pause; there is no pause button.
- **No pre-send staging:** selected files are offered immediately, as before. An outgoing offer can be cancelled
  before any data moves, which covers "remove before sending" without changing the engine's flow.
- **No settings menu:** theme is the only preference, so it lives in the header.

## Dependencies added

- **Runtime:** `tailwindcss`, `@tailwindcss/vite`, `radix-ui`, `class-variance-authority`, `clsx`,
  `tailwind-merge`, `lucide-react`, `sonner`, `gsap`, `@gsap/react`, `lenis`, `@fontsource-variable/inter`,
  `@fontsource-variable/jetbrains-mono`.
- **Dev:** `tw-animate-css`.

## Files

- **New:**
  - `components.json`
  - `src/styles/globals.css`
  - `src/lib/utils.ts`, `src/lib/theme.ts`, `src/lib/motion.ts`
  - `src/components/ui/*`
  - `src/components/{AppHeader,IdentitySection,ConnectSection,SessionSection,TransferRow,NoticeToasts,common,transferState}`
  - `e2e/ui.spec.ts`
- **Rewritten:** `src/App.tsx`, `src/main.tsx`, `src/components/{FilesPanel,ChatPanel,IncomingRequestDialog,Blocker}.tsx`.
- **Removed:** `src/styles/app.css`, `src/components/{TopBar,IdentityCard,ConnectCard,SessionCard,TransferItem,Notices,icons}.tsx`.
- **Config:** `vite.config.ts` (Tailwind plugin, `@` alias), `tsconfig.json` (paths), `eslint.config.js`
  (`react/prop-types` off for TypeScript), `vercel.json` (CSP), `index.html` (theme colour).

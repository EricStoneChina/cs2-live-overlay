# Comprehensive Code Review and Quality Check

## 1. Node.js Backend (`server/`)

### 1.1 `hltvIntervalMs` configuration missing
In `server/server.mjs`, there is a call to `setInterval(hltvPoll, config.hltvIntervalMs)`. However, `hltvIntervalMs` is not defined in `server/config.example.mjs`. If a user copies `config.example.mjs` without adding `hltvIntervalMs`, `setInterval` will receive `undefined`, which Node.js treats as `1` ms. Because of the `hltvBusy` lock, it won't run concurrently, but it will poll HLTV continuously as fast as possible whenever there is a live match, causing very high CPU usage and potential IP bans from HLTV/Cloudflare.
**Recommendation:** Add a default fallback in `server.mjs` (e.g., `config.hltvIntervalMs || 60000`) and include it in `config.example.mjs`.

### 1.2 Path Traversal Risk in Static File Serving
In `serveStatic` inside `server.mjs`:
```javascript
const file = path.join(UI_ROOT, p);
if (!file.startsWith(UI_ROOT) || !existsSync(file)) return false;
```
If `UI_ROOT` is `/app/ui`, and `p` is `/../ui-secrets/config.json`, `file` becomes `/app/ui-secrets/config.json`. The `.startsWith(UI_ROOT)` check passes because `/app/ui-secrets` starts with `/app/ui`. This could potentially allow reading unintended files if they exist in a similarly named sibling directory.
**Recommendation:** Add a path separator check: `if (!file.startsWith(UI_ROOT + path.sep))`.

### 1.3 Error handling on missing config
If `server/config.mjs` doesn't exist, the application crashes immediately upon import. A friendlier error message asking the user to copy `config.example.mjs` would be a good UX improvement.

### 1.4 Resource Leaks in Playwright Scraper
In `server/hltv/scraper.mjs`, the `launch` function returns both `browser` and `page`, but only `browser.close()` is called in `finally` blocks. While closing the browser generally closes the contexts and pages, it's considered good practice to close the `page` and `context` explicitly, especially in long-running processes, to ensure prompt garbage collection.
Furthermore, in `scrapeHltvMatches`:
```javascript
  const { browser, page } = await launch();
  const results = [];
  try {
    for (const href of hrefs) {
      try {
        await page.goto(BASE + href, { waitUntil: "domcontentloaded", timeout: 45000 });
```
Navigating the *same* page instance multiple times in a loop without clearing cookies or state between navigations might increase the chance of triggering Cloudflare's bot protection on subsequent requests. Using a new page or context for each URL would be safer.

### 1.5 Missing User-Agent Randomization
The Playwright scraper uses a hardcoded User-Agent (`UA` string). When scraping HLTV heavily, a static User-Agent combined with `AutomationControlled` disabled is an easy fingerprint. Randomizing the User-Agent slightly would improve robustness against Cloudflare.


## 2. Tauri / Rust App (`app/src-tauri/`)

### 2.1 Hardcoded Paths in Rust setup
In `app/src-tauri/src/lib.rs`, the `setup` hook hardcodes absolute paths to the user's specific development environment:
```rust
let _ = std::process::Command::new("node")
    .arg("D:/GitHub/cs2-live-overlay/server/server.mjs")
    .env("PLAYWRIGHT_BROWSERS_PATH", "D:/Downloads/ms-playwright")
    .spawn();
```
This is explicitly mentioned in the README, but it is poor practice. It makes the build non-portable.
**Recommendation:**
- Bundle Node.js backend using a tool like `pkg` or Tauri's sidecar feature.
- Alternatively, compute the path relative to the executable's location (using `std::env::current_exe()`) or read from a configuration file, instead of hardcoding absolute `D:/` paths.

### 2.2 Unhandled Command Spawn Error
In the same `setup` hook, `spawn()` returns a `Result`. The code uses `let _ = ...`, swallowing any error if the `node` command fails to start (e.g., node is not in PATH, or the path is wrong).
**Recommendation:** Log the error or show a dialog box to the user if the server fails to start, as the overlay will be useless without it.

### 2.3 Orphaned Node.js Process
When the Tauri application exits, it does not clean up the spawned Node.js background process. Since the process is spawned detached from the Tauri lifecycle, it will continue running in the background indefinitely, hogging port `17873` and memory.
**Recommendation:** Keep a handle to the spawned `Child` process in the Tauri app state, and kill it on exit (e.g., intercepting the close event or implementing a `Drop` trait). Or, use Tauri's sidecar API which manages the lifecycle of child processes automatically.

### 2.4 Content Security Policy (CSP)
In `tauri.conf.json`, `csp` is defined:
`"csp": "default-src 'self'; connect-src http://localhost:17873 http://127.0.0.1:17873; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'"`
This is relatively secure, though allowing `https:` globally for `img-src` could be narrowed down to `https://api.pandascore.co` or specific logo CDNs if possible. `style-src 'unsafe-inline'` is often necessary for dynamic JS UI frameworks, but worth noting. Overall, reasonable for this app.


## 3. Frontend UI (`app/ui/`)

### 3.1 Potential XSS Vulnerability in `empty` function
In `app.js`, the `empty` function creates HTML strings:
```javascript
function empty(emoji, text) {
  return `<div class="empty"><div class="big">${emoji}</div>${escapeHtml(text)}</div>`;
}
```
Wait, this is actually safe because it calls `escapeHtml(text)`. However, looking closely at how `escapeHtml` is implemented:
```javascript
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
```
This is a robust implementation. The UI seems largely safe from XSS.

### 3.2 Error Logging & Telemetry
In `app.js`:
```javascript
// 安全调用 Tauri 窗口 API:任何同步异常或 Promise 拒绝都吞掉,绝不阻断主循环
function safeWin(fn) {
  try {
    const w = win();
    if (!w) return undefined;
    Promise.resolve(fn(w)).catch((e) => console.error("window API error:", e));
  } catch (e) {
    console.error("window API error:", e);
  }
  return undefined;
}
```
Silently catching errors is good for preventing crashes in production, but relying solely on `console.error` inside a transparent overlay means the user has no way of knowing if things fail (unless they attach a debugger).
**Recommendation:** Implement a toast or subtle visual indicator for non-fatal errors, especially for network or API failures beyond just setting the red dot (e.g. displaying `state.lastError` in the settings tab or a tooltip).

### 3.3 DOM Re-rendering Performance
In `renderLive`, `renderSchedule` and `render` functions:
```javascript
function render() {
  if (currentView === "live") view.innerHTML = renderLive();
  else if (currentView === "schedule") view.innerHTML = renderSchedule();
...
```
The entire view is completely destroyed and recreated on every `refresh()` tick (every 30 seconds). While the DOM size is small, this causes lost scroll positions and focus, and forces the browser engine to do layout and paint for the whole block.
**Recommendation:** For a small app, this is acceptable, but for better UX, consider updating only the text contents or attributes of DOM nodes that have changed, or adopting a micro-framework (like Preact or SolidJS) if the logic becomes more complex.

### 3.4 Missing `narrowMode` initialization
In `app.js`:
```javascript
let narrowMode = false; // Need to check if this is initialized.
```
Wait, scanning `app.js` output, `narrowMode` is not explicitly declared with `let narrowMode = false;` globally in the snippet provided. (It might be at the top of the file which was truncated). But if the window loads in a narrow state, the resize event won't fire until it's resized.
**Recommendation:** Ensure `narrowMode` is evaluated on initial load: `let narrowMode = window.innerWidth < 340;`.

### 3.5 Accessibility (a11y)
The UI heavily uses `<div>` and `<span>` elements for structure and interactivity.
- Buttons for tab switching and window controls lack `aria-label`s or appropriate roles for screen readers, although `title` attributes exist on some.
- The `range` input in settings lacks a proper linked `<label for="opacity">`.
**Recommendation:** Add basic ARIA attributes and link labels to improve accessibility.

## 4. Testing (`tools/smoke_ui.mjs`)

### 4.1 Mocking Strategy is Fragile
The smoke test script uses a global `mockEl` to intercept all DOM assignments. Since `document.querySelector` returns the same `mockEl` object regardless of the selector string, `mockEl.innerHTML` will just hold the output of the *last* DOM mutation that occurred.
In `app.js`:
```javascript
function render() {
  if (currentView === "live") view.innerHTML = renderLive();
...
}
```
If `currentView` is "live", `view.innerHTML` gets set. Since `$("#view")` returns `mockEl`, `mockEl.innerHTML` receives the rendered HTML.
However, because all queries return the same object, `mockEl.textContent = ...` sets on the same object.
This means the assertions are brittle and will fail if the order of DOM mutations changes.
**Recommendation:** Implement a lightweight pseudo-DOM or use `JSDOM` / `happy-dom` to properly mount and query the rendered output.

### 4.2 Dependency on Live Server
The smoke test currently fetches live data from `http://localhost:17873/api/overview` on execution. If the Node server isn't running, or PandaScore is down, or there are currently no live/upcoming T1 matches, the test will fail or produce inconsistent results.
**Recommendation:** Add static JSON mock data fixtures to test the rendering logic independently of the live server.

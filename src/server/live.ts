// §42.3: the Live preview's bridge. The desk serves a film's HTML page sandboxed (an opaque origin), so it can't reach
// into the page; it posts the playhead's time instead, and this script, added to the page as it is served, moves the
// page there. The page says how: window.rushesSeek(seconds). A HyperFrames page (bundled, so its runtime is in it) is
// also moved through the player it exposes, window.__player.seek. Nothing else is guessed: a page that can't be moved
// to a time says so, and the desk tells the user.
const BRIDGE = `<script data-rushes-live>(function () {
  var asked = null, done = null;
  function seek(t) {
    if (typeof window.rushesSeek === "function") return window.rushesSeek(t);
    if (window.__player && typeof window.__player.seek === "function") return window.__player.seek(t);
  }
  function can() { return typeof window.rushesSeek === "function" || !!(window.__player && typeof window.__player.seek === "function"); }
  function run() {
    if (asked === null || asked === done) return;
    var t = asked;
    done = t;
    try { var r = seek(t); if (r && typeof r.then === "function") r.then(null, report); } catch (e) { report(e); }
  }
  function report(e) { parent.postMessage({ rushes: "live-error", message: String(e && e.message || e) }, "*"); }
  addEventListener("message", function (e) {
    var d = e.data;
    if (e.source !== parent || !d) return;
    if (d.rushes === "hello") { ready(); return; }
    if (d.rushes !== "seek" || typeof d.t !== "number") return;
    asked = d.t;
    requestAnimationFrame(run);
  });
  function ready() { parent.postMessage({ rushes: "live-ready", seekable: can() }, "*"); run(); }
  if (document.readyState === "complete") setTimeout(ready, 0); else addEventListener("load", function () { setTimeout(ready, 0); });
})();</script>`;

/** The page with the bridge added: before </body> when there is one, else at the end. */
export function withLiveBridge(html: string): string {
  const at = html.search(/<\/body\s*>/i);
  return at === -1 ? html + BRIDGE : html.slice(0, at) + BRIDGE + html.slice(at);
}

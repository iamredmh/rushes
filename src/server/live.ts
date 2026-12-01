// §42.3: the Live preview's bridge. The desk serves a film's HTML page sandboxed (an opaque origin), so it can't reach
// into the page; it posts the playhead's time instead, and this script, added to the page as it is served, moves the
// page there. The page says how: window.rushesSeek(seconds) when it defines one, else HyperFrames' own seek
// (window.__hf.seek), else every GSAP timeline it registered (window.__timelines).
const BRIDGE = `<script data-rushes-live>(function () {
  var asked = null, done = null;
  function seek(t) {
    if (typeof window.rushesSeek === "function") return window.rushesSeek(t);
    if (window.__hf && typeof window.__hf.seek === "function") return window.__hf.seek(t);
    var tls = window.__timelines;
    if (tls) for (var k in tls) { var tl = tls[k]; if (tl && typeof tl.seek === "function") { if (tl.pause) tl.pause(); tl.seek(t, false); } }
  }
  function can() { return typeof window.rushesSeek === "function" || !!(window.__hf && window.__hf.seek) || !!window.__timelines; }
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

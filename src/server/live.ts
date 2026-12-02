// §42.3: the Live preview's bridge. The desk serves a film's HTML page sandboxed (an opaque origin), so it can't reach
// into the page; it posts the playhead's time instead, and this script, added to the page as it is served, moves the
// page there. The page says how: window.rushesSeek(seconds). A HyperFrames page (bundled, so its runtime is in it) is
// also moved through the player it exposes, window.__player.seek. Nothing else is guessed: a page that can't be moved
// to a time says so, and the desk tells the user.
// §43.6: the bridge also keeps the page quiet (the desk's own audio is the film's sound) and counts the files that
// failed to load (images, video, scripts, stylesheets, font faces), so the desk can fall back to the last render when
// the page is not whole. It sits at the start of <head> so it is listening before anything has started loading.
const BRIDGE = `<script data-rushes-live>(function () {
  var asked = null, done = null, missing = 0, posted = 0, isReady = false, timer = null;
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
  function mute(el) { try { el.muted = true; } catch (e) {} }
  function muteAll() { try { var m = document.querySelectorAll("audio,video"); for (var i = 0; i < m.length; i++) mute(m[i]); } catch (e) {} }
  function quiet(e) { var t = e.target; if (t && (t.tagName === "AUDIO" || t.tagName === "VIDEO")) mute(t); }
  addEventListener("play", quiet, true);
  addEventListener("loadstart", quiet, true);
  try {
    var play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { mute(this); return play.apply(this, arguments); };
  } catch (e) {}
  function silence(name) {
    try {
      var Base = window[name];
      if (typeof Base !== "function") return;
      var Quiet = class extends Base {
        constructor(...args) { super(...args); try { var p = this.suspend(); if (p && p.catch) p.catch(function () {}); } catch (e) {} }
        resume() { return Promise.resolve(); }
      };
      Object.defineProperty(window, name, { value: Quiet, configurable: true, writable: true });
    } catch (e) {}
  }
  silence("AudioContext");
  silence("webkitAudioContext");
  function counts(t) {
    var n = t && t.tagName;
    if (n === "IMG" || n === "VIDEO" || n === "SCRIPT") return true;
    if (n === "SOURCE") return !!(t.parentNode && t.parentNode.tagName === "VIDEO");
    if (n === "LINK") return /stylesheet/i.test(String(t.rel || ""));
    return false;
  }
  function failed(n) { missing += n; note(); }
  function note() {
    if (!isReady) return;
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (missing > posted) { posted = missing; parent.postMessage({ rushes: "live-missing", count: missing }, "*"); }
    }, 1500);
  }
  addEventListener("error", function (e) { if (counts(e.target)) failed(1); }, true);
  try { if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener("loadingerror", function (e) { failed(e.fontfaces ? e.fontfaces.length : 1); }); } catch (e) {}
  function ready() { isReady = true; parent.postMessage({ rushes: "live-ready", seekable: can() }, "*"); muteAll(); run(); if (missing > 0) note(); }
  if (document.readyState === "complete") setTimeout(ready, 0); else addEventListener("load", function () { setTimeout(ready, 0); });
})();</script>`;

/** The page with the bridge added: straight after <head …>, else after <html …>, else at the start. */
export function withLiveBridge(html: string): string {
  const open = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<html(?:\s[^>]*)?>/i.exec(html);
  if (!open) return BRIDGE + html;
  const at = open.index + open[0].length;
  return html.slice(0, at) + BRIDGE + html.slice(at);
}

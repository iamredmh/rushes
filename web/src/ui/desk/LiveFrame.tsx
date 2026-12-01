// §42.3: the Live preview. The film's HTML page, sandboxed, drawn exactly over the picture at the cut's own size and
// moved to the player's time on every frame. The <video> underneath stays the clock (play, scrub, frame steps, notes and
// the sound all follow it as before); this only replaces what you see.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

export interface LiveFrameProps {
  video: string;
  /** When the page last changed: a new value loads it again. */
  at: string;
  player: { current: HTMLVideoElement | null };
  /** Where the picture is drawn in the frame, in px. */
  pic: { x: number; y: number; w: number; h: number };
  /** The page's own size, the cut's: it is laid out at this size and scaled to fit. */
  width: number;
  height: number;
  onProblem(message: string | null): void;
}

export function LiveFrame({ video, at, player, pic, width, height, onProblem }: LiveFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);

  // Listening before the page can speak (a layout effect runs before the frame's first paint and its load).
  useLayoutEffect(() => {
    setReady(false);
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as { rushes?: string; seekable?: boolean; message?: string } | null;
      if (d?.rushes === "live-ready") {
        setReady(true);
        onProblem(d.seekable ? null : "This page can't be moved to a time. Ask your agent to add window.rushesSeek.");
      } else if (d?.rushes === "live-error") onProblem(`The page hit an error: ${String(d.message ?? "")}`.slice(0, 200));
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  }, [video, at]);

  // Every frame, the player's time goes to the page when it has moved. A paused player sends nothing new.
  useEffect(() => {
    if (!ready) return;
    let last = -1;
    let id = 0;
    const tick = () => {
      const t = player.current?.currentTime ?? 0;
      if (t !== last) {
        last = t;
        frame.current?.contentWindow?.postMessage({ rushes: "seek", t }, "*");
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [ready, player]);

  const scale = width > 0 ? pic.w / width : 1;
  return (
    <iframe
      ref={frame}
      class="liveframe"
      title="Live preview"
      // Scripts only: an opaque origin, so the page can't reach the desk or its storage (the server says so too).
      sandbox="allow-scripts"
      src={`/live/${encodeURIComponent(video)}/?at=${encodeURIComponent(at)}`}
      style={{ left: `${pic.x}px`, top: `${pic.y}px`, width: `${width}px`, height: `${height}px`, transform: `scale(${scale})` }}
      // Belt and braces: the page's own "ready" can be missed if it spoke first, so the frame's load says hello and the
      // page answers (and the player's clock starts at once).
      onLoad={() => frame.current?.contentWindow?.postMessage({ rushes: "hello" }, "*")}
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}

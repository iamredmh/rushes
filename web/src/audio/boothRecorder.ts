// §44: the Booth's microphone. It opens the chosen microphone with the browser's voice processing off (no echo
// cancelling, noise suppression or automatic gain: they colour a voiceover and pump on pauses), meters it all the time
// it is open, and keeps every sample between start() and stop(). The take's timing is worked out from the audio clock:
// `capturedAt` is the context time of the first sample kept (booth.ts syncStartSample).

const WORKLET = `
class BoothTap extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.port.onmessage = (e) => { this.on = e.data === "start"; if (this.on) this.first = true; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let peak = 0, sum = 0;
    for (let i = 0; i < ch.length; i++) { const v = ch[i]; const a = v < 0 ? -v : v; if (a > peak) peak = a; sum += v * v; }
    const msg = { peak, rms: Math.sqrt(sum / ch.length) };
    if (this.on) { msg.samples = ch.slice(0); if (this.first) { msg.at = currentFrame / sampleRate; this.first = false; } }
    this.port.postMessage(msg);
    return true;
  }
}
registerProcessor("booth-tap", BoothTap);
`;

export interface Level {
  rms: number;
  peak: number;
}

export class BoothRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[] = [];
  private recording = false;
  private lvl: Level = { rms: 0, peak: 0 };
  private held = 0;
  /** Context time of the first sample kept since start(); NaN until it arrives. */
  capturedAt = NaN;
  /** The label of the microphone in use. */
  label = "";
  deviceId = "";
  /** Called when the microphone goes away (unplugged, or access taken back). */
  onEnded: (() => void) | null = null;
  /** Called when a sample reaches full scale while recording or metering. */
  onClip: (() => void) | null = null;

  get rate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  /** The audio clock, also used to time the picture's first frame. */
  get context(): AudioContext | null {
    return this.ctx;
  }

  /** How long sound takes from the microphone to the page: the context's own latency plus the device's, if it says. */
  get latency(): number {
    const track = this.stream?.getAudioTracks()[0];
    const dev = (track?.getSettings() as MediaTrackSettings & { latency?: number })?.latency;
    return (this.ctx?.baseLatency ?? 0) + (typeof dev === "number" && Number.isFinite(dev) ? dev : 0);
  }

  get open(): boolean {
    return !!this.stream;
  }

  get isRecording(): boolean {
    return this.recording;
  }

  /** Opens (or switches to) a microphone. Throws the browser's error when access is refused or none is there. */
  async openMic(deviceId?: string): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    this.closeStream();
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    this.label = track?.label ?? "";
    this.deviceId = (track?.getSettings().deviceId as string | undefined) ?? deviceId ?? "";
    track?.addEventListener("ended", () => this.onEnded?.());
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: "interactive" });
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
      try {
        await this.ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    // Not awaited: without a click on the page yet, resume() waits for one, and the meter can start once it comes.
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
    this.src = this.ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.ctx, "booth-tap", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    this.node.port.onmessage = (e: MessageEvent<{ peak: number; rms: number; samples?: Float32Array; at?: number }>) => {
      const m = e.data;
      // The meter falls back slowly, as meters do, so a word's peak stays readable.
      this.lvl = { rms: Math.max(m.rms, this.lvl.rms * 0.92), peak: Math.max(m.peak, this.lvl.peak * 0.97) };
      if (m.peak >= 0.995 && performance.now() - this.held > 3000) {
        this.held = performance.now();
        this.onClip?.();
      }
      if (this.recording && m.samples) {
        if (m.at !== undefined) this.capturedAt = m.at;
        this.chunks.push(m.samples);
      }
    };
    this.src.connect(this.node);
  }

  /** The microphones, with their names once access has been given. */
  async devices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && d.deviceId !== "communications");
  }

  level(): Level {
    return this.lvl;
  }

  /** Called from a click (Record), which lets a suspended audio clock run. */
  wake(): void {
    if (this.ctx?.state === "suspended") void this.ctx.resume().catch(() => {});
  }

  start(): void {
    this.chunks = [];
    this.capturedAt = NaN;
    this.recording = true;
    this.node?.port.postMessage("start");
  }

  /** Stops keeping samples and returns them all, joined. */
  stop(): Float32Array {
    this.recording = false;
    this.node?.port.postMessage("stop");
    const len = this.chunks.reduce((a, c) => a + c.length, 0);
    const out = new Float32Array(len);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    this.chunks = [];
    return out;
  }

  private closeStream(): void {
    this.src?.disconnect();
    this.node?.disconnect();
    if (this.node) this.node.port.onmessage = null;
    this.src = null;
    this.node = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
  }

  close(): void {
    this.recording = false;
    this.closeStream();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

export interface MetronomeCallbacks {
  onBeatTick?: (info: {
    isCountIn: boolean;
    beatInBar: number; // 1-indexed
    barNumber: number; // 1-indexed for playback, negative/countdown for count-in
    countInRemaining: number; // beats left before music starts
    continuousBeat: number; // 0-indexed music beat (negative during count-in)
  }) => void;
  onPlaybackEnd?: () => void;
}

/**
 * Sample-accurate Web Audio API lookahead scheduler for metronome clicks
 * and synchronized ribbon playback clock.
 */
export class MetronomeClock {
  private ctx: AudioContext | null = null;
  private isPlaying = false;
  private bpm = 96;
  private beatsPerBar = 4;
  private countInBars = 1;
  private metronomeEnabled = true;
  private volume = 0.7;
  private totalMusicBeats = 0;

  // AudioContext time corresponding to music beat 0 (after count-in finishes)
  private musicStartCtxTime = 0;
  private nextBeatToSchedule = 0; // integer; negative during count-in
  private schedulerTimer: number | null = null;
  private lastReportedBeat = Number.NaN;
  private callbacks: MetronomeCallbacks = {};

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setCallbacks(cb: MetronomeCallbacks) {
    this.callbacks = cb;
  }

  public configure(opts: {
    bpm?: number;
    beatsPerBar?: number;
    countInBars?: number;
    metronomeEnabled?: boolean;
    volume?: number;
    totalMusicBeats?: number;
  }) {
    const oldBpm = this.bpm;
    if (opts.bpm !== undefined && opts.bpm > 0) {
      this.bpm = opts.bpm;
    }
    if (opts.beatsPerBar !== undefined && opts.beatsPerBar >= 1) {
      this.beatsPerBar = Math.round(opts.beatsPerBar);
    }
    if (opts.countInBars !== undefined && opts.countInBars >= 0) {
      this.countInBars = Math.round(opts.countInBars);
    }
    if (opts.metronomeEnabled !== undefined) {
      this.metronomeEnabled = opts.metronomeEnabled;
    }
    if (opts.volume !== undefined) {
      this.volume = Math.max(0, Math.min(1, opts.volume));
    }
    if (opts.totalMusicBeats !== undefined) {
      this.totalMusicBeats = Math.max(0, opts.totalMusicBeats);
    }

    // Re-anchor musicStartCtxTime seamlessly when BPM changes mid-playback
    if (this.isPlaying && this.ctx && opts.bpm !== undefined && opts.bpm !== oldBpm) {
      const now = this.ctx.currentTime;
      const elapsedSec = now - this.musicStartCtxTime;
      const currentBeat = elapsedSec * (oldBpm / 60);
      this.musicStartCtxTime = now - currentBeat * (60 / this.bpm);
    }
  }

  public start(startMusicBeat = 0, skipCountIn = false) {
    const ctx = this.ensureContext();
    this.stop();

    const countInBeats = skipCountIn ? 0 : this.countInBars * this.beatsPerBar;
    const secPerBeat = 60 / this.bpm;
    const leadIn = 0.06; // tiny buffer for crisp first click
    this.musicStartCtxTime = ctx.currentTime + leadIn + countInBeats * secPerBeat - startMusicBeat * secPerBeat;
    this.nextBeatToSchedule = Math.floor(startMusicBeat) - countInBeats;
    this.lastReportedBeat = Number.NaN;
    this.isPlaying = true;

    this.schedulerTimer = window.setInterval(() => this.runScheduler(), 25);
    this.runScheduler();
  }

  public stop() {
    this.isPlaying = false;
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  public dispose() {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  /**
   * Returns current continuous beat relative to music beat 0.
   * Negative values mean we are currently inside the count-in.
   */
  public getCurrentBeat(): number {
    if (!this.isPlaying || !this.ctx) return 0;
    const secPerBeat = 60 / this.bpm;
    return (this.ctx.currentTime - this.musicStartCtxTime) / secPerBeat;
  }

  private scheduleClick(time: number, isAccent: boolean, isCountIn: boolean) {
    if (!this.ctx || !this.metronomeEnabled || this.volume <= 0.005) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    // Clean, woody metronome click frequencies
    const freq = isAccent ? (isCountIn ? 1180 : 1040) : isCountIn ? 820 : 720;
    osc.type = isCountIn ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(freq, time);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.55, time + 0.045);

    const peak = this.volume * (isAccent ? 0.55 : 0.34);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peak, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(time);
    osc.stop(time + 0.06);
  }

  private runScheduler() {
    if (!this.isPlaying || !this.ctx) return;
    const now = this.ctx.currentTime;
    const secPerBeat = 60 / this.bpm;
    const lookaheadSec = 0.12;

    while (this.musicStartCtxTime + this.nextBeatToSchedule * secPerBeat < now + lookaheadSec) {
      const beatIdx = this.nextBeatToSchedule;
      if (this.totalMusicBeats > 0 && beatIdx >= this.totalMusicBeats) {
        break;
      }
      const time = this.musicStartCtxTime + beatIdx * secPerBeat;
      const isCountIn = beatIdx < 0;
      const mod = ((beatIdx % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar;
      const isAccent = mod === 0;
      if (time >= now - 0.02) {
        this.scheduleClick(time, isAccent, isCountIn);
      }
      this.nextBeatToSchedule += 1;
    }

    const currentBeat = this.getCurrentBeat();
    const floored = Math.floor(currentBeat);
    if (floored !== this.lastReportedBeat) {
      this.lastReportedBeat = floored;
      const isCountIn = floored < 0;
      const beatInBar = (((floored % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar) + 1;
      const barNumber = isCountIn
        ? Math.ceil(floored / this.beatsPerBar) - 1
        : Math.floor(floored / this.beatsPerBar) + 1;
      this.callbacks.onBeatTick?.({
        isCountIn,
        beatInBar,
        barNumber,
        countInRemaining: isCountIn ? Math.abs(floored) : 0,
        continuousBeat: currentBeat,
      });
    }

    if (this.totalMusicBeats > 0 && currentBeat >= this.totalMusicBeats) {
      this.stop();
      this.callbacks.onPlaybackEnd?.();
    }
  }
}

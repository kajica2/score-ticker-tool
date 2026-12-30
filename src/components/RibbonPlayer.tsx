import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Scissors,
  Minus,
  Plus,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import type { ScoreDoc, InstrumentDoc, PageAnnotationDoc, StaffBox, ScrollMode } from '../types';
import { renderPdfPageToCanvas } from '../lib/pdfEngine';
import { MetronomeClock } from '../lib/metronome';

interface RibbonSegment {
  key: string;
  pageIndex: number;
  staff: StaffBox;
  srcCanvas: HTMLCanvasElement;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  displayX: number; // pixel offset inside full ribbon
  displayW: number;
  startBeat: number;
  beatCount: number;
  barAnchors: { beat: number; px: number; isMeasureStart: boolean; barLabel?: number }[];
}

interface RibbonPlayerProps {
  score: ScoreDoc;
  pdfDoc: PDFDocumentProxy;
  instruments: InstrumentDoc[];
  pages: PageAnnotationDoc[];
  activeInstrumentId: string | null;
  onSelectInstrument: (id: string) => void;
  onUpdatePlaybackPrefs: (
    prefs: Partial<
      Pick<
        ScoreDoc,
        | 'defaultBpm'
        | 'timeSignatureNumerator'
        | 'timeSignatureDenominator'
        | 'countInBars'
        | 'metronomeEnabled'
        | 'metronomeVolume'
        | 'trimContinuationMargin'
        | 'scrollMode'
      >
    >
  ) => void;
  onOpenEditor: () => void;
}

const TIME_SIGS = [
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [6, 8],
  [9, 8],
  [12, 8],
] as const;

export function RibbonPlayer({
  score,
  pdfDoc,
  instruments,
  pages,
  activeInstrumentId,
  onSelectInstrument,
  onUpdatePlaybackPrefs,
  onOpenEditor,
}: RibbonPlayerProps) {
  const [bpm, setBpm] = useState(score.defaultBpm);
  const [beatsPerBar, setBeatsPerBar] = useState(score.timeSignatureNumerator);
  const [den, setDen] = useState(score.timeSignatureDenominator);
  const [countInBars, setCountInBars] = useState(score.countInBars);
  const [metronomeOn, setMetronomeOn] = useState(score.metronomeEnabled);
  const [volume, setVolume] = useState(score.metronomeVolume);
  const [trimClefs, setTrimClefs] = useState(score.trimContinuationMargin);
  const [scrollMode, setScrollMode] = useState<ScrollMode>(score.scrollMode);
  const [ribbonHeight, setRibbonHeight] = useState(210);

  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingRibbon, setLoadingRibbon] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [currentBeatDisplay, setCurrentBeatDisplay] = useState(0);
  const [countInNumber, setCountInNumber] = useState<number | null>(null);
  const [beatFlash, setBeatFlash] = useState(0);
  const [manualBeat, setManualBeat] = useState(0);

  const clockRef = useRef<MetronomeClock | null>(null);
  const ribbonTrackRef = useRef<HTMLDivElement | null>(null);
  const ribbonCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pageCanvasCacheRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const rafRef = useRef<number | null>(null);
  const cursorRatio = 0.24; // fixed playhead at 24% from left edge

  // Keep local state in sync when switching scores
  useEffect(() => {
    setBpm(score.defaultBpm);
    setBeatsPerBar(score.timeSignatureNumerator);
    setDen(score.timeSignatureDenominator);
    setCountInBars(score.countInBars);
    setMetronomeOn(score.metronomeEnabled);
    setVolume(score.metronomeVolume);
    setTrimClefs(score.trimContinuationMargin);
    setScrollMode(score.scrollMode);
  }, [score.id]);

  // Clear cached page canvases when switching PDF
  useEffect(() => {
    pageCanvasCacheRef.current.clear();
  }, [pdfDoc]);

  const effectiveInstrumentId =
    activeInstrumentId && instruments.some((i) => i.id === activeInstrumentId)
      ? activeInstrumentId
      : instruments[0]?.id ?? null;

  // Ordered staff entries for the selected instrument
  const orderedStaves = useMemo(() => {
    const entries: { pageIndex: number; staff: StaffBox }[] = [];
    const sortedPages = [...pages].sort((a, b) => a.pageIndex - b.pageIndex);
    for (const p of sortedPages) {
      const matching = p.staves
        .filter((s) => (effectiveInstrumentId ? s.instrumentId === effectiveInstrumentId : true))
        .sort((a, b) => a.order - b.order || a.y - b.y);
      for (const s of matching) {
        entries.push({ pageIndex: p.pageIndex, staff: s });
      }
    }
    return entries;
  }, [pages, effectiveInstrumentId]);

  const [renderedLayout, setRenderedLayout] = useState<{
    segments: RibbonSegment[];
    totalWidth: number;
    totalBeats: number;
    anchors: { beat: number; px: number }[];
    measureTicks: { px: number; label: string; isPageStart?: boolean }[];
  }>({ segments: [], totalWidth: 0, totalBeats: 0, anchors: [], measureTicks: [] });

  // Render crisp cropped ribbon canvas whenever staves, zoom height, or trim option changes
  useEffect(() => {
    let cancelled = false;
    async function buildRibbon() {
      if (orderedStaves.length === 0) {
        setRenderedLayout({ segments: [], totalWidth: 0, totalBeats: 0, anchors: [], measureTicks: [] });
        setLoadingRibbon(false);
        return;
      }

      setLoadingRibbon(true);
      setRenderError(null);

      try {
        // Ensure all required PDF pages are rendered at high DPI for razor-sharp cropping
        const neededPages = Array.from(new Set(orderedStaves.map((e) => e.pageIndex)));
        for (const pIdx of neededPages) {
          if (!pageCanvasCacheRef.current.has(pIdx)) {
            const { canvas } = await renderPdfPageToCanvas(pdfDoc, pIdx, 1800);
            if (cancelled) return;
            pageCanvasCacheRef.current.set(pIdx, canvas);
          }
        }

        const segments: RibbonSegment[] = [];
        const measureTicks: { px: number; label: string; isPageStart?: boolean }[] = [];
        let cursorX = 0;
        let runningBeat = 0;
        let barCounter = 1;
        let prevPageIdx = -1;

        for (let i = 0; i < orderedStaves.length; i++) {
          const { pageIndex, staff } = orderedStaves[i];
          const srcCanvas = pageCanvasCacheRef.current.get(pageIndex);
          if (!srcCanvas) continue;

          const trimRatio = trimClefs && i > 0 ? Math.min(0.4, Math.max(0, staff.trimLeftRatio ?? 0.08)) : 0;
          const rawCropX = staff.x * srcCanvas.width;
          const rawCropW = staff.width * srcCanvas.width;
          const cropX = rawCropX + rawCropW * trimRatio;
          const cropW = Math.max(12, rawCropW * (1 - trimRatio));
          const cropY = staff.y * srcCanvas.height;
          const cropH = Math.max(12, staff.height * srcCanvas.height);

          const displayW = Math.round((cropW / cropH) * ribbonHeight);

          // Derive beat-locked anchors strictly inside the un-trimmed region
          const rawBars = (staff.barlines || [])
            .filter((b) => b > trimRatio + 0.03 && b < 0.995)
            .sort((a, b) => a - b);

          const barPointsPx: number[] = [0];
          for (const b of rawBars) {
            const normAfterTrim = (b - trimRatio) / (1 - trimRatio);
            barPointsPx.push(Math.round(normAfterTrim * displayW));
          }
          if (barPointsPx[barPointsPx.length - 1] < displayW - 18) {
            barPointsPx.push(displayW);
          }

          const measuresInStaff = Math.max(1, barPointsPx.length - 1);
          const staffBeats = measuresInStaff * beatsPerBar;
          const barAnchors: RibbonSegment['barAnchors'] = [];

          for (let m = 0; m < barPointsPx.length; m++) {
            const px = cursorX + barPointsPx[m];
            const beat = runningBeat + m * beatsPerBar;
            barAnchors.push({ beat, px, isMeasureStart: true, barLabel: m < measuresInStaff ? barCounter + m : undefined });
            if (m < measuresInStaff) {
              measureTicks.push({
                px,
                label: `${barCounter + m}`,
                isPageStart: m === 0 && pageIndex !== prevPageIdx && i > 0,
              });
            }
          }

          segments.push({
            key: `${pageIndex}_${staff.id}_${i}`,
            pageIndex,
            staff,
            srcCanvas,
            cropX,
            cropY,
            cropW,
            cropH,
            displayX: cursorX,
            displayW,
            startBeat: runningBeat,
            beatCount: staffBeats,
            barAnchors,
          });

          prevPageIdx = pageIndex;
          barCounter += measuresInStaff;
          runningBeat += staffBeats;
          cursorX += displayW;
        }

        // Flatten sorted global beat->px anchors for fast O(n) interpolation
        const anchors: { beat: number; px: number }[] = [];
        for (const seg of segments) {
          for (const a of seg.barAnchors) {
            if (anchors.length === 0 || a.beat > anchors[anchors.length - 1].beat) {
              anchors.push({ beat: a.beat, px: a.px });
            }
          }
        }
        if (anchors.length === 0 && cursorX > 0) {
          anchors.push({ beat: 0, px: 0 }, { beat: runningBeat || beatsPerBar, px: cursorX });
        }

        // Paint stitched high-DPI ribbon onto canvas
        const outCanvas = ribbonCanvasRef.current;
        if (outCanvas) {
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          // Clamp max backing canvas width to stay safe within browser canvas limits (<= 16000px)
          const safeScale = cursorX * dpr > 15000 ? 15000 / Math.max(1, cursorX) : dpr;
          outCanvas.width = Math.max(1, Math.round(cursorX * safeScale));
          outCanvas.height = Math.max(1, Math.round(ribbonHeight * safeScale));
          outCanvas.style.width = `${cursorX}px`;
          outCanvas.style.height = `${ribbonHeight}px`;

          const ctx = outCanvas.getContext('2d');
          if (ctx) {
            ctx.scale(safeScale, safeScale);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, cursorX, ribbonHeight);
            for (const seg of segments) {
              ctx.drawImage(
                seg.srcCanvas,
                seg.cropX,
                seg.cropY,
                seg.cropW,
                seg.cropH,
                seg.displayX,
                0,
                seg.displayW,
                ribbonHeight
              );
              // Subtle join line between stitched staves
              if (seg.displayX > 0) {
                ctx.fillStyle = 'rgba(29, 78, 216, 0.2)';
                ctx.fillRect(seg.displayX, 0, 1.5, ribbonHeight);
              }
            }
          }
        }

        setRenderedLayout({
          segments,
          totalWidth: cursorX,
          totalBeats: runningBeat,
          anchors,
          measureTicks,
        });
        setManualBeat((prev) => Math.min(prev, Math.max(0, runningBeat)));
      } catch (err) {
        console.error('Ribbon build error:', err);
        setRenderError('Failed to render cropped staves from PDF.');
      } finally {
        if (!cancelled) setLoadingRibbon(false);
      }
    }

    void buildRibbon();
    return () => {
      cancelled = true;
    };
  }, [orderedStaves, pdfDoc, ribbonHeight, trimClefs, beatsPerBar]);

  // Convert a beat number to exact ribbon pixel offset
  const beatToPx = useCallback(
    (beat: number): number => {
      const { anchors, totalWidth, totalBeats } = renderedLayout;
      if (totalWidth === 0 || totalBeats === 0) return 0;
      if (beat <= 0) return 0;
      if (beat >= totalBeats) return totalWidth;

      if (scrollMode === 'constant') {
        return (beat / totalBeats) * totalWidth;
      }

      for (let i = 1; i < anchors.length; i++) {
        const a0 = anchors[i - 1];
        const a1 = anchors[i];
        if (beat <= a1.beat) {
          const span = Math.max(0.0001, a1.beat - a0.beat);
          const t = (beat - a0.beat) / span;
          return a0.px + t * (a1.px - a0.px);
        }
      }
      return totalWidth;
    },
    [renderedLayout, scrollMode]
  );

  // Paint horizontal transform cleanly onto GPU-composited track
  const applyScrollTransform = useCallback(
    (beat: number) => {
      const track = ribbonTrackRef.current;
      const stage = stageRef.current;
      if (!track || !stage) return;
      const cursorX = stage.clientWidth * cursorRatio;
      const px = beatToPx(beat);
      const translateX = cursorX - px;
      track.style.transform = `translate3d(${translateX.toFixed(2)}px, 0, 0)`;
    },
    [beatToPx]
  );

  // Initialize Web Audio metronome clock once
  useEffect(() => {
    const clock = new MetronomeClock();
    clock.setCallbacks({
      onBeatTick: ({ isCountIn, countInRemaining }) => {
        setCountInNumber(isCountIn ? countInRemaining : null);
        setBeatFlash((n) => n + 1);
      },
      onPlaybackEnd: () => {
        setIsPlaying(false);
        setCountInNumber(null);
      },
    });
    clockRef.current = clock;
    return () => {
      clock.dispose();
      clockRef.current = null;
    };
  }, []);

  // Keep metronome configured with live controls
  useEffect(() => {
    clockRef.current?.configure({
      bpm,
      beatsPerBar,
      countInBars,
      metronomeEnabled: metronomeOn,
      volume,
      totalMusicBeats: renderedLayout.totalBeats,
    });
  }, [bpm, beatsPerBar, countInBars, metronomeOn, volume, renderedLayout.totalBeats]);

  // Smooth 60fps animation frame loop synced to Web Audio clock
  useEffect(() => {
    if (!isPlaying) {
      applyScrollTransform(manualBeat);
      setCurrentBeatDisplay(manualBeat);
      return;
    }

    const tick = () => {
      const clock = clockRef.current;
      if (!clock || !clock.getIsPlaying()) return;
      const beat = clock.getCurrentBeat();
      applyScrollTransform(beat);
      setCurrentBeatDisplay(Math.max(0, beat));
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, manualBeat, applyScrollTransform]);

  // Reposition on window resize
  useEffect(() => {
    const onResize = () => applyScrollTransform(isPlaying ? clockRef.current?.getCurrentBeat() ?? manualBeat : manualBeat);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [applyScrollTransform, isPlaying, manualBeat]);

  const togglePlay = useCallback(() => {
    const clock = clockRef.current;
    if (!clock || renderedLayout.totalBeats === 0) return;

    if (isPlaying) {
      const b = Math.max(0, Math.min(renderedLayout.totalBeats, clock.getCurrentBeat()));
      clock.stop();
      setIsPlaying(false);
      setCountInNumber(null);
      setManualBeat(b);
    } else {
      const startAt = manualBeat >= renderedLayout.totalBeats - 0.1 ? 0 : manualBeat;
      if (startAt === 0) setManualBeat(0);
      clock.start(startAt, startAt > 0 && countInBars > 0);
      setIsPlaying(true);
    }
  }, [isPlaying, manualBeat, renderedLayout.totalBeats, countInBars]);

  const restart = useCallback(() => {
    clockRef.current?.stop();
    setIsPlaying(false);
    setCountInNumber(null);
    setManualBeat(0);
    setCurrentBeatDisplay(0);
    applyScrollTransform(0);
  }, [applyScrollTransform]);

  // Keyboard shortcuts: Space = Play/Pause, R = Restart
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        restart();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, restart]);

  const currentBar = Math.floor(currentBeatDisplay / beatsPerBar) + 1;
  const currentBeatInBar = (Math.floor(currentBeatDisplay) % beatsPerBar) + 1;
  const totalBars = Math.max(1, Math.ceil(renderedLayout.totalBeats / beatsPerBar));

  return (
    <div className="flex flex-col h-[calc(100vh-3.5rem)] bg-[#f4f6f9] overflow-hidden">
      {/* Top Player Bar: Title, Part Switcher, Live Measure Readout */}
      <div className="bg-white border-b border-slate-200 px-5 md:px-7 py-3 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="min-w-0 flex items-center gap-4">
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-slate-900 truncate max-w-[260px]">
              {score.title}
            </h1>
            {score.composer && (
              <p className="text-xs text-slate-500 truncate max-w-[260px]">{score.composer}</p>
            )}
          </div>

          {/* Instrument Part Switcher */}
          {instruments.length > 0 && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-[440px]">
              {instruments.map((inst) => {
                const active = inst.id === effectiveInstrumentId;
                return (
                  <button
                    key={inst.id}
                    type="button"
                    onClick={() => {
                      restart();
                      onSelectInstrument(inst.id);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span
                      style={{ backgroundColor: inst.color }}
                      className="w-2 h-2 rounded-full shrink-0"
                    />
                    {inst.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-4 shrink-0">
          {/* Live Bar / Beat Readout */}
          <div className="flex items-center gap-3 text-sm font-mono tabular-nums text-slate-700">
            <span>
              Bar <strong className="text-slate-900">{String(currentBar).padStart(2, '0')}</strong>
              <span className="text-slate-400"> / {String(totalBars).padStart(2, '0')}</span>
            </span>
            <span className="text-slate-300">|</span>
            <div className="flex items-center gap-1">
              {Array.from({ length: beatsPerBar }).map((_, bIdx) => {
                const active = isPlaying && countInNumber === null && bIdx + 1 === currentBeatInBar;
                return (
                  <span
                    key={`${bIdx}-${active ? beatFlash : 0}`}
                    className={`w-2.5 h-2.5 rounded-full transition-colors duration-75 ${
                      active
                        ? bIdx === 0
                          ? 'bg-blue-700'
                          : 'bg-blue-400'
                        : 'bg-slate-200'
                    }`}
                  />
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenEditor}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5" />
            Edit Crops
          </button>
        </div>
      </div>

      {/* Main Ribbon Stage */}
      <div
        ref={stageRef}
        className="flex-1 relative flex flex-col justify-center overflow-hidden bg-white select-none"
      >
        {loadingRibbon && (
          <div className="absolute inset-0 z-30 bg-white/90 flex items-center justify-center">
            <div className="inline-flex items-center gap-2 text-sm text-slate-600">
              <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
              Building scrolling ribbon...
            </div>
          </div>
        )}

        {renderError && (
          <div className="max-w-md mx-auto p-6 text-center">
            <AlertCircle className="w-7 h-7 text-rose-600 mx-auto mb-2" />
            <p className="text-sm text-slate-800">{renderError}</p>
          </div>
        )}

        {!loadingRibbon && !renderError && orderedStaves.length === 0 && (
          <div className="max-w-md mx-auto p-6 text-center">
            <p className="text-base font-semibold text-slate-900 mb-1">
              No staves assigned to this part yet
            </p>
            <p className="text-sm text-slate-600 mb-4">
              Open the Crop Editor to detect staves on your PDF pages and assign them to an
              instrument part.
            </p>
            <button
              type="button"
              onClick={onOpenEditor}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 cursor-pointer"
            >
              <Scissors className="w-4 h-4" />
              Open Crop Editor
            </button>
          </div>
        )}

        {/* Count-In Indicator */}
        {countInNumber !== null && (
          <div
            style={{ left: `${cursorRatio * 100}%` }}
            className="absolute top-12 -translate-x-1/2 z-30 pointer-events-none"
          >
            <div className="px-4 py-1.5 rounded-lg bg-blue-700 text-white font-mono text-2xl font-semibold tabular-nums shadow-md">
              {countInNumber}
            </div>
            <p className="text-[11px] font-medium text-blue-700 text-center mt-1">Count-in</p>
          </div>
        )}

        {/* Fixed Playhead Reading Cursor */}
        {orderedStaves.length > 0 && (
          <div
            style={{ left: `${cursorRatio * 100}%` }}
            className="absolute top-0 bottom-0 w-0.5 bg-blue-700 z-20 pointer-events-none"
          >
            <div className="absolute top-3 -left-1.5 w-3.5 h-3.5 rotate-45 bg-blue-700 rounded-[2px]" />
            <div className="absolute bottom-3 -left-1.5 w-3.5 h-3.5 rotate-45 bg-blue-700 rounded-[2px]" />
          </div>
        )}

        {/* Subtle Left Past-Zone Shade */}
        {orderedStaves.length > 0 && (
          <div
            style={{ width: `${cursorRatio * 100}%` }}
            className="absolute top-0 bottom-0 left-0 bg-gradient-to-r from-slate-100/75 to-slate-100/20 z-10 pointer-events-none"
          />
        )}

        {/* GPU-Composited Scrolling Track */}
        <div
          className={`relative w-full overflow-hidden py-10 ${orderedStaves.length === 0 ? 'hidden' : ''}`}
          onWheel={(e) => {
            if (isPlaying || renderedLayout.totalBeats === 0) return;
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            const next = Math.max(0, Math.min(renderedLayout.totalBeats, manualBeat + delta * 0.01));
            setManualBeat(next);
          }}
        >
          <div
            ref={ribbonTrackRef}
            className="relative will-change-transform"
            style={{ width: `${renderedLayout.totalWidth}px` }}
          >
            {/* Measure & Page Ticks Rail Above Staves */}
            <div className="relative h-6 mb-2 border-b border-slate-200/80">
              {renderedLayout.measureTicks.map((t, idx) => (
                <div
                  key={idx}
                  style={{ left: `${t.px}px` }}
                  className="absolute bottom-0 flex items-end gap-1 -translate-x-0.5 pointer-events-none"
                >
                  <div className={`w-px ${t.isPageStart ? 'h-4 bg-blue-600' : 'h-2.5 bg-slate-300'}`} />
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 leading-none pb-0.5">
                    {t.label}
                  </span>
                </div>
              ))}
            </div>

            {/* Stitched High-DPI Cropped PDF Canvas */}
            <canvas
              ref={ribbonCanvasRef}
              className="block border-y border-slate-200/70 shadow-xs"
            />
          </div>
        </div>
      </div>

      {/* Bottom Transport & Timing Controls */}
      <footer className="bg-white border-t border-slate-200 px-5 md:px-7 py-3.5 shrink-0">
        {/* Progress Scrubber */}
        <div className="flex items-center gap-3 mb-3">
          <span className="text-[11px] font-mono tabular-nums text-slate-500 w-10 text-right">
            Bar {currentBar}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(1, renderedLayout.totalBeats)}
            step={0.1}
            value={isPlaying ? currentBeatDisplay : manualBeat}
            onChange={(e) => {
              const b = Number(e.target.value);
              if (isPlaying) {
                clockRef.current?.start(b, true);
              } else {
                setManualBeat(b);
                applyScrollTransform(b);
              }
            }}
            className="flex-1 studio-slider"
          />
          <span className="text-[11px] font-mono tabular-nums text-slate-500 w-14">
            {totalBars} bars
          </span>
        </div>

        {/* Transport Controls Row */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          {/* Play / Restart + BPM */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={renderedLayout.totalBeats === 0 || loadingRibbon}
              onClick={togglePlay}
              className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>

            <button
              type="button"
              onClick={restart}
              title="Restart (R)"
              className="p-2 text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <div className="h-6 w-px bg-slate-200 mx-1 hidden sm:block" />

            {/* BPM Control */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const next = Math.max(20, bpm - 2);
                  setBpm(next);
                  onUpdatePlaybackPrefs({ defaultBpm: next });
                }}
                className="p-1.5 text-slate-600 bg-slate-100 rounded-md hover:bg-slate-200 cursor-pointer"
                aria-label="Decrease BPM"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <div className="flex items-baseline gap-1 px-2 min-w-[74px] justify-center">
                <input
                  type="number"
                  min={20}
                  max={300}
                  value={bpm}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (v >= 20 && v <= 300) {
                      setBpm(v);
                      onUpdatePlaybackPrefs({ defaultBpm: v });
                    }
                  }}
                  className="w-11 text-center font-mono text-sm font-semibold tabular-nums text-slate-900 bg-transparent focus:outline-none"
                />
                <span className="text-[11px] font-medium text-slate-500">BPM</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = Math.min(300, bpm + 2);
                  setBpm(next);
                  onUpdatePlaybackPrefs({ defaultBpm: next });
                }}
                className="p-1.5 text-slate-600 bg-slate-100 rounded-md hover:bg-slate-200 cursor-pointer"
                aria-label="Increase BPM"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Timing, Metronome, Zoom & Pacing Options */}
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select
              aria-label="Time signature"
              value={`${beatsPerBar}/${den}`}
              onChange={(e) => {
                const [n, d] = e.target.value.split('/').map(Number);
                setBeatsPerBar(n);
                setDen(d);
                onUpdatePlaybackPrefs({ timeSignatureNumerator: n, timeSignatureDenominator: d });
              }}
              className="px-2 py-1.5 font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600"
            >
              {TIME_SIGS.map(([n, d]) => (
                <option key={`${n}/${d}`} value={`${n}/${d}`}>
                  {n}/{d}
                </option>
              ))}
            </select>

            <select
              aria-label="Count-in bars"
              value={countInBars}
              onChange={(e) => {
                const v = Number(e.target.value);
                setCountInBars(v);
                onUpdatePlaybackPrefs({ countInBars: v });
              }}
              className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value={0}>No count-in</option>
              <option value={1}>1 bar count-in</option>
              <option value={2}>2 bar count-in</option>
            </select>

            <div className="flex items-center gap-2 pl-1">
              <button
                type="button"
                onClick={() => {
                  const next = !metronomeOn;
                  setMetronomeOn(next);
                  onUpdatePlaybackPrefs({ metronomeEnabled: next });
                }}
                title={metronomeOn ? 'Mute metronome' : 'Enable metronome'}
                className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                  metronomeOn
                    ? 'text-blue-700 bg-blue-50 border-blue-200'
                    : 'text-slate-400 bg-slate-50 border-slate-200'
                }`}
              >
                {metronomeOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setVolume(v);
                  onUpdatePlaybackPrefs({ metronomeVolume: v });
                }}
                className="w-16 studio-slider"
                aria-label="Metronome volume"
              />
            </div>

            <div className="h-5 w-px bg-slate-200 hidden sm:block" />

            <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={trimClefs}
                onChange={(e) => {
                  const next = e.target.checked;
                  setTrimClefs(next);
                  onUpdatePlaybackPrefs({ trimContinuationMargin: next });
                }}
                className="accent-blue-700"
              />
              Trim clefs
            </label>

            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setScrollMode('measure');
                  onUpdatePlaybackPrefs({ scrollMode: 'measure' });
                }}
                className={`px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer ${
                  scrollMode === 'measure' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Bar-Sync
              </button>
              <button
                type="button"
                onClick={() => {
                  setScrollMode('constant');
                  onUpdatePlaybackPrefs({ scrollMode: 'constant' });
                }}
                className={`px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer ${
                  scrollMode === 'constant' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Steady
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-500">Size</span>
              <input
                type="range"
                min={140}
                max={320}
                step={10}
                value={ribbonHeight}
                onChange={(e) => setRibbonHeight(Number(e.target.value))}
                className="w-20 studio-slider"
                aria-label="Ribbon zoom height"
              />
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

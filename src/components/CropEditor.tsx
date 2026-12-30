import { useState, useEffect, useRef, useCallback } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  Play,
  Plus,
  Trash2,
  ScanLine,
  Sparkles,
  SquareDashed,
  SplitSquareVertical,
  Check,
  Loader2,
  Layers,
  Wand2,
  X,
} from 'lucide-react';
import {
  PART_PALETTE,
  type ScoreDoc,
  type InstrumentDoc,
  type PageAnnotationDoc,
  type StaffBox,
  type AnalyzedStaffResponse,
} from '../types';
import {
  renderPdfPageToCanvas,
  detectStavesFromCanvas,
  detectBarlinesInStaff,
  captureSnapshotForAi,
} from '../lib/pdfEngine';
import { makeSafeId } from '../lib/scoreService';

type ToolMode = 'select' | 'draw' | 'barline';
type DragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';

interface CropEditorProps {
  score: ScoreDoc;
  pdfDoc: PDFDocumentProxy;
  instruments: InstrumentDoc[];
  pages: PageAnnotationDoc[];
  saveState: 'saved' | 'saving' | 'dirty' | 'local';
  onUpdateScoreMeta: (updates: { title?: string; composer?: string }) => void;
  onUpdatePlaybackPrefs: (
    prefs: Partial<Pick<ScoreDoc, 'defaultBpm' | 'timeSignatureNumerator' | 'timeSignatureDenominator'>>
  ) => void;
  onAddInstrument: (name: string, color?: string, clef?: string) => Promise<InstrumentDoc>;
  onUpdateInstrument: (inst: InstrumentDoc) => void;
  onDeleteInstrument: (instId: string) => void;
  onUpdatePage: (pageIndex: number, aspectRatio: number, staves: StaffBox[]) => void;
  onApplyAiResult: (pageIndex: number, aspectRatio: number, result: AnalyzedStaffResponse) => void;
  onOpenPlayer: () => void;
}

const TIME_SIGS = [
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [6, 8],
  [9, 8],
  [12, 8],
  [3, 8],
] as const;

export function CropEditor({
  score,
  pdfDoc,
  instruments,
  pages,
  saveState,
  onUpdateScoreMeta,
  onUpdatePlaybackPrefs,
  onAddInstrument,
  onUpdateInstrument,
  onDeleteInstrument,
  onUpdatePage,
  onApplyAiResult,
  onOpenPlayer,
}: CropEditorProps) {
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [pageRendering, setPageRendering] = useState(true);
  const [pageAspect, setPageAspect] = useState(0.7727);
  const [aiBusy, setAiBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [newInstName, setNewInstName] = useState('');
  const [titleDraft, setTitleDraft] = useState(score.title);
  const [composerDraft, setComposerDraft] = useState(score.composer || '');

  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const [drawDraft, setDrawDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const dragStateRef = useRef<{
    staffId: string;
    handle: DragHandle;
    startX: number;
    startY: number;
    orig: StaffBox;
  } | null>(null);

  useEffect(() => {
    setTitleDraft(score.title);
    setComposerDraft(score.composer || '');
  }, [score.id, score.title, score.composer]);

  const currentPageDoc = pages.find((p) => p.pageIndex === activePageIndex);
  const currentStaves = currentPageDoc?.staves ?? [];
  const selectedStaff = currentStaves.find((s) => s.id === selectedStaffId) ?? null;

  // Render active PDF page to display canvas
  useEffect(() => {
    let cancelled = false;
    setPageRendering(true);
    setNotice(null);

    renderPdfPageToCanvas(pdfDoc, activePageIndex, 1300)
      .then(({ canvas, aspectRatio }) => {
        if (cancelled) return;
        renderedCanvasRef.current = canvas;
        setPageAspect(aspectRatio);
        const target = displayCanvasRef.current;
        if (target) {
          target.width = canvas.width;
          target.height = canvas.height;
          const ctx = target.getContext('2d');
          ctx?.drawImage(canvas, 0, 0);
        }
        setPageRendering(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('PDF page render error:', err);
        setNotice({ kind: 'error', text: 'Could not render this PDF page.' });
        setPageRendering(false);
      });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, activePageIndex]);

  const handleDetectCurrentPage = useCallback(() => {
    const canvas = renderedCanvasRef.current;
    if (!canvas) return;
    const detected = detectStavesFromCanvas(canvas);
    if (detected.length === 0) {
      setNotice({
        kind: 'info',
        text: 'No clean 5-line staves detected automatically. Try "AI Identify Parts" or draw boxes directly.',
      });
      return;
    }

    // Preserve alternating instrument assignment if instruments already exist
    const assigned = detected.map((s, idx) => ({
      ...s,
      instrumentId: instruments.length > 0 ? instruments[idx % instruments.length].id : undefined,
    }));
    onUpdatePage(activePageIndex, pageAspect, assigned);
    setSelectedStaffId(assigned[0]?.id ?? null);
    setNotice({
      kind: 'info',
      text: `Detected ${assigned.length} individual ${assigned.length === 1 ? 'staff' : 'staves'} on page ${activePageIndex + 1}.`,
    });
  }, [activePageIndex, pageAspect, instruments, onUpdatePage]);

  const handleDetectAllPages = async () => {
    setBatchBusy(true);
    setNotice(null);
    let totalFound = 0;
    try {
      for (let p = 0; p < score.pageCount; p++) {
        const { canvas, aspectRatio } = await renderPdfPageToCanvas(pdfDoc, p, 1200);
        const detected = detectStavesFromCanvas(canvas);
        if (detected.length > 0) {
          const assigned = detected.map((s, idx) => ({
            ...s,
            instrumentId: instruments.length > 0 ? instruments[idx % instruments.length].id : undefined,
          }));
          onUpdatePage(p, aspectRatio, assigned);
          totalFound += assigned.length;
        }
      }
      setNotice({
        kind: 'info',
        text: `Scanned all ${score.pageCount} pages and detected ${totalFound} individual staves.`,
      });
    } catch (err) {
      console.error(err);
      setNotice({ kind: 'error', text: 'Failed while scanning all pages.' });
    } finally {
      setBatchBusy(false);
    }
  };

  const handleAiAnalyze = async () => {
    const canvas = renderedCanvasRef.current;
    if (!canvas) return;
    setAiBusy(true);
    setNotice(null);
    try {
      const imageDataUrl = captureSnapshotForAi(canvas, 1280);
      const existingHints = instruments.map((i) => i.name).join(', ');
      const res = await fetch('/api/analyze-score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl, existingHints }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Analysis failed (${res.status}).`);
      }
      const result = data as AnalyzedStaffResponse;
      if (!result.staves || result.staves.length === 0) {
        setNotice({ kind: 'info', text: 'AI did not find any musical staves on this page.' });
        return;
      }

      // Compute exact barlines inside each AI-returned staff box using local pixel scan
      onApplyAiResult(activePageIndex, pageAspect, result);
      setNotice({
        kind: 'info',
        text: `AI identified ${result.staves.length} individual staves and matched instrument parts on page ${activePageIndex + 1}.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI analysis failed.';
      setNotice({ kind: 'error', text: msg });
    } finally {
      setAiBusy(false);
    }
  };

  const handleAssignAlternating = () => {
    if (instruments.length === 0 || currentStaves.length === 0) return;
    const sorted = [...currentStaves].sort((a, b) => a.y - b.y);
    const updated = sorted.map((s, idx) => ({
      ...s,
      order: idx,
      instrumentId: instruments[idx % instruments.length].id,
    }));
    onUpdatePage(activePageIndex, pageAspect, updated);
    setNotice({
      kind: 'info',
      text: `Assigned staves top-to-bottom across ${instruments.length} instrument${instruments.length === 1 ? '' : 's'}.`,
    });
  };

  const handleRedetectBarlines = (staff: StaffBox) => {
    const canvas = renderedCanvasRef.current;
    if (!canvas) return;
    const bars = detectBarlinesInStaff(canvas, staff);
    const updated = currentStaves.map((s) => (s.id === staff.id ? { ...s, barlines: bars } : s));
    onUpdatePage(activePageIndex, pageAspect, updated);
  };

  const updateStaff = (staffId: string, patch: Partial<StaffBox>) => {
    const updated = currentStaves.map((s) => (s.id === staffId ? { ...s, ...patch } : s));
    onUpdatePage(activePageIndex, pageAspect, updated);
  };

  const removeStaff = useCallback(
    (staffId: string) => {
      const updated = currentStaves
        .filter((s) => s.id !== staffId)
        .map((s, idx) => ({ ...s, order: idx }));
      onUpdatePage(activePageIndex, pageAspect, updated);
      if (selectedStaffId === staffId) setSelectedStaffId(null);
    },
    [currentStaves, onUpdatePage, activePageIndex, pageAspect, selectedStaffId]
  );

  // Keyboard shortcut: Delete / Backspace removes the currently selected staff box
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!selectedStaffId) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeStaff(selectedStaffId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedStaffId, removeStaff]);

  const getRelativePoint = (clientX: number, clientY: number) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  // Drag / Resize handlers
  const beginStaffDrag = (e: React.PointerEvent, staff: StaffBox, handle: DragHandle) => {
    if (toolMode !== 'select') return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedStaffId(staff.id);
    dragStateRef.current = {
      staffId: staff.id,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      orig: { ...staff },
    };
  };

  const onOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (toolMode === 'draw') {
      const pt = getRelativePoint(e.clientX, e.clientY);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrawDraft({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
      return;
    }
    if (toolMode === 'select') {
      setSelectedStaffId(null);
    }
  };

  const onOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drawDraft && toolMode === 'draw') {
      const pt = getRelativePoint(e.clientX, e.clientY);
      setDrawDraft({ ...drawDraft, x1: pt.x, y1: pt.y });
      return;
    }

    const drag = dragStateRef.current;
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!drag || !rect) return;

    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    const o = drag.orig;
    let x = o.x;
    let y = o.y;
    let width = o.width;
    let height = o.height;

    if (drag.handle === 'move') {
      x = Math.max(0, Math.min(1 - o.width, o.x + dx));
      y = Math.max(0, Math.min(1 - o.height, o.y + dy));
    } else {
      if (drag.handle.includes('w')) {
        const right = o.x + o.width;
        x = Math.max(0, Math.min(right - 0.04, o.x + dx));
        width = right - x;
      }
      if (drag.handle.includes('e')) {
        width = Math.max(0.04, Math.min(1 - o.x, o.width + dx));
      }
      if (drag.handle.includes('n')) {
        const bottom = o.y + o.height;
        y = Math.max(0, Math.min(bottom - 0.025, o.y + dy));
        height = bottom - y;
      }
      if (drag.handle.includes('s')) {
        height = Math.max(0.025, Math.min(1 - o.y, o.height + dy));
      }
    }

    updateStaff(drag.staffId, {
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      width: Number(width.toFixed(4)),
      height: Number(height.toFixed(4)),
    });
  };

  const onOverlayPointerUp = () => {
    dragStateRef.current = null;
    if (drawDraft && toolMode === 'draw') {
      const x = Math.min(drawDraft.x0, drawDraft.x1);
      const y = Math.min(drawDraft.y0, drawDraft.y1);
      const width = Math.abs(drawDraft.x1 - drawDraft.x0);
      const height = Math.abs(drawDraft.y1 - drawDraft.y0);
      setDrawDraft(null);

      if (width > 0.05 && height > 0.02) {
        const newStaff: StaffBox = {
          id: makeSafeId('st'),
          instrumentId: selectedStaff?.instrumentId ?? instruments[0]?.id,
          x: Number(x.toFixed(4)),
          y: Number(y.toFixed(4)),
          width: Number(width.toFixed(4)),
          height: Number(height.toFixed(4)),
          order: currentStaves.length,
          trimLeftRatio: currentStaves.length > 0 ? 0.08 : 0,
          barlines: [],
        };
        if (renderedCanvasRef.current) {
          newStaff.barlines = detectBarlinesInStaff(renderedCanvasRef.current, newStaff);
        }
        onUpdatePage(activePageIndex, pageAspect, [...currentStaves, newStaff]);
        setSelectedStaffId(newStaff.id);
        setToolMode('select');
      }
    }
  };

  const handleBarlineClickOnStaff = (e: React.MouseEvent, staff: StaffBox) => {
    if (toolMode !== 'barline') return;
    e.stopPropagation();
    const boxRect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const relX = Math.max(0.02, Math.min(0.99, (e.clientX - boxRect.left) / boxRect.width));

    // If clicked near an existing barline, remove it; otherwise add a new one
    const existingIdx = staff.barlines.findIndex((b) => Math.abs(b - relX) < 0.022);
    let nextBars: number[];
    if (existingIdx >= 0) {
      nextBars = staff.barlines.filter((_, i) => i !== existingIdx);
    } else {
      nextBars = [...staff.barlines, Number(relX.toFixed(4))].sort((a, b) => a - b);
    }
    updateStaff(staff.id, { barlines: nextBars });
    setSelectedStaffId(staff.id);
  };

  const handleAddPartSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newInstName.trim();
    if (!trimmed) return;
    await onAddInstrument(trimmed);
    setNewInstName('');
  };

  const getInstrument = (instId?: string) => instruments.find((i) => i.id === instId);

  return (
    <div className="flex flex-col h-[calc(100vh-3.5rem)] overflow-hidden bg-[#f4f6f9]">
      {/* Editor Toolbar */}
      <div className="bg-white border-b border-slate-200 px-4 md:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          {/* Tool Mode Segmented Control */}
          <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setToolMode('select')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'select' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Adjust Crops
            </button>
            <button
              type="button"
              onClick={() => setToolMode('draw')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'draw' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <SquareDashed className="w-3.5 h-3.5" />
              Draw Staff
            </button>
            <button
              type="button"
              onClick={() => setToolMode('barline')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'barline' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <SplitSquareVertical className="w-3.5 h-3.5" />
              Edit Barlines
            </button>
          </div>

          <div className="h-5 w-px bg-slate-200 mx-1 hidden sm:block" />

          <button
            type="button"
            disabled={pageRendering || batchBusy}
            onClick={handleDetectCurrentPage}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <ScanLine className="w-3.5 h-3.5" />
            Detect Staves
          </button>

          <button
            type="button"
            disabled={pageRendering || aiBusy}
            onClick={handleAiAnalyze}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {aiBusy ? 'Analyzing...' : 'AI Identify Parts'}
          </button>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="inline-flex items-center gap-1 text-xs text-slate-500 whitespace-nowrap">
            {saveState === 'saving' && (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                Saving...
              </>
            )}
            {saveState === 'saved' && (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Saved to cloud
              </>
            )}
            {saveState === 'dirty' && 'Unsaved changes'}
            {saveState === 'local' && 'Local session'}
          </span>

          <button
            type="button"
            onClick={onOpenPlayer}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            Open Ribbon Player
          </button>
        </div>
      </div>

      {/* Main 3-Column Editor Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Rail: Pages */}
        <aside className="w-40 md:w-44 bg-white border-r border-slate-200 flex flex-col shrink-0">
          <div className="px-3 py-2.5 border-b border-slate-100 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">Pages ({score.pageCount})</span>
          </div>
          <div className="flex-1 overflow-y-auto subtle-scroll p-2 space-y-1.5">
            {Array.from({ length: score.pageCount }).map((_, idx) => {
              const pDoc = pages.find((p) => p.pageIndex === idx);
              const count = pDoc?.staves.length ?? 0;
              const isActive = idx === activePageIndex;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setActivePageIndex(idx);
                    setSelectedStaffId(null);
                  }}
                  className={`w-full px-3 py-2 rounded-lg text-left transition-colors cursor-pointer flex items-center justify-between ${
                    isActive
                      ? 'bg-blue-50 text-blue-800 border border-blue-200'
                      : 'text-slate-700 hover:bg-slate-50 border border-transparent'
                  }`}
                >
                  <span className="text-xs font-medium tabular-nums">Page {idx + 1}</span>
                  <span className={`text-[11px] tabular-nums ${count > 0 ? 'text-slate-500' : 'text-slate-300'}`}>
                    {count} {count === 1 ? 'staff' : 'staves'}
                  </span>
                </button>
              );
            })}
          </div>
          {score.pageCount > 1 && (
            <div className="p-2 border-t border-slate-100">
              <button
                type="button"
                disabled={batchBusy}
                onClick={handleDetectAllPages}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                {batchBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Layers className="w-3 h-3" />}
                Scan All Pages
              </button>
            </div>
          )}
        </aside>

        {/* Center Canvas Viewport */}
        <div className="flex-1 overflow-auto subtle-scroll p-4 md:p-6 flex flex-col items-center">
          {notice && (
            <div
              className={`w-full max-w-3xl mb-4 px-3.5 py-2 rounded-lg text-xs border flex items-center justify-between gap-3 ${
                notice.kind === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : 'bg-blue-50 border-blue-200 text-blue-900'
              }`}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-current opacity-60 hover:opacity-100 cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          <div
            className="relative bg-white border border-slate-200 shadow-sm w-full max-w-3xl select-none"
            style={{ aspectRatio: String(pageAspect) }}
          >
            <canvas ref={displayCanvasRef} className="w-full h-full block" />

            {pageRendering && (
              <div className="absolute inset-0 bg-white/80 flex items-center justify-center">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-slate-600">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                  Rendering page {activePageIndex + 1}...
                </div>
              </div>
            )}

            {/* Interactive Crop & Barline Overlay */}
            <div
              ref={overlayRef}
              onPointerDown={onOverlayPointerDown}
              onPointerMove={onOverlayPointerMove}
              onPointerUp={onOverlayPointerUp}
              className={`absolute inset-0 ${
                toolMode === 'draw' ? 'cursor-crosshair' : toolMode === 'barline' ? 'cursor-cell' : 'cursor-default'
              }`}
            >
              {currentStaves.map((staff, idx) => {
                const inst = getInstrument(staff.instrumentId);
                const color = inst?.color || '#64748B';
                const isSelected = staff.id === selectedStaffId;
                return (
                  <div
                    key={staff.id}
                    onPointerDown={(e) => beginStaffDrag(e, staff, 'move')}
                    onClick={(e) => {
                      if (toolMode === 'barline') {
                        handleBarlineClickOnStaff(e, staff);
                      } else {
                        e.stopPropagation();
                        setSelectedStaffId(staff.id);
                      }
                    }}
                    style={{
                      left: `${staff.x * 100}%`,
                      top: `${staff.y * 100}%`,
                      width: `${staff.width * 100}%`,
                      height: `${staff.height * 100}%`,
                      borderColor: color,
                      backgroundColor: isSelected ? `${color}1A` : `${color}0D`,
                    }}
                    className={`absolute border rounded-xs transition-shadow ${
                      isSelected ? 'ring-2 ring-offset-0 shadow-sm z-20' : 'z-10'
                    } ${toolMode === 'select' ? 'cursor-move' : toolMode === 'barline' ? 'cursor-cell' : ''}`}
                  >
                    {/* Label tab with inline delete button */}
                    <div
                      style={{ backgroundColor: color }}
                      className="group/tab absolute -top-5 left-0 flex items-center gap-1 pl-1.5 pr-1 py-0.5 text-[10px] font-medium text-white rounded-t-xs whitespace-nowrap leading-none"
                    >
                      <span className="pointer-events-none">
                        {inst ? inst.name : staff.detectedLabel || `Staff ${idx + 1}`}
                      </span>
                      <button
                        type="button"
                        title="Delete this detected staff"
                        aria-label={`Delete ${inst ? inst.name : staff.detectedLabel || `Staff ${idx + 1}`}`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeStaff(staff.id);
                        }}
                        className="p-0.5 rounded-xs text-white/80 hover:text-white hover:bg-black/25 transition-colors cursor-pointer"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </div>

                    {/* Optional continuation left-trim shade */}
                    {score.trimContinuationMargin && (staff.trimLeftRatio ?? 0) > 0 && (
                      <div
                        style={{ width: `${(staff.trimLeftRatio ?? 0) * 100}%` }}
                        className="absolute top-0 bottom-0 left-0 bg-slate-900/12 border-r border-dashed border-slate-500/60 pointer-events-none"
                      />
                    )}

                    {/* Barline markers */}
                    {staff.barlines.map((bx, bIdx) => (
                      <div
                        key={bIdx}
                        style={{ left: `${bx * 100}%` }}
                        className={`absolute top-0 bottom-0 w-px pointer-events-none ${
                          toolMode === 'barline'
                            ? 'bg-rose-600/90 border-l border-dashed border-rose-500'
                            : 'bg-blue-700/45 border-l border-dashed border-blue-600/60'
                        }`}
                      />
                    ))}

                    {/* Corner Resize Handles */}
                    {toolMode === 'select' && isSelected && (
                      <>
                        {(['nw', 'ne', 'sw', 'se'] as DragHandle[]).map((h) => (
                          <div
                            key={h}
                            onPointerDown={(e) => beginStaffDrag(e, staff, h)}
                            style={{ backgroundColor: color }}
                            className={`absolute w-2.5 h-2.5 rounded-full border border-white shadow-xs ${
                              h === 'nw' ? '-top-1.5 -left-1.5 cursor-nwse-resize' : ''
                            } ${h === 'ne' ? '-top-1.5 -right-1.5 cursor-nesw-resize' : ''} ${
                              h === 'sw' ? '-bottom-1.5 -left-1.5 cursor-nesw-resize' : ''
                            } ${h === 'se' ? '-bottom-1.5 -right-1.5 cursor-nwse-resize' : ''}`}
                          />
                        ))}
                        {(['n', 's', 'w', 'e'] as DragHandle[]).map((h) => (
                          <div
                            key={h}
                            onPointerDown={(e) => beginStaffDrag(e, staff, h)}
                            style={{ backgroundColor: color }}
                            className={`absolute rounded-full border border-white ${
                              h === 'n' ? '-top-1 left-1/2 -translate-x-1/2 w-5 h-1.5 cursor-ns-resize' : ''
                            } ${h === 's' ? '-bottom-1 left-1/2 -translate-x-1/2 w-5 h-1.5 cursor-ns-resize' : ''} ${
                              h === 'w' ? '-left-1 top-1/2 -translate-y-1/2 w-1.5 h-5 cursor-ew-resize' : ''
                            } ${h === 'e' ? '-right-1 top-1/2 -translate-y-1/2 w-1.5 h-5 cursor-ew-resize' : ''}`}
                          />
                        ))}
                      </>
                    )}
                  </div>
                );
              })}

              {/* New Staff Draw Draft */}
              {drawDraft && (
                <div
                  style={{
                    left: `${Math.min(drawDraft.x0, drawDraft.x1) * 100}%`,
                    top: `${Math.min(drawDraft.y0, drawDraft.y1) * 100}%`,
                    width: `${Math.abs(drawDraft.x1 - drawDraft.x0) * 100}%`,
                    height: `${Math.abs(drawDraft.y1 - drawDraft.y0) * 100}%`,
                  }}
                  className="absolute border-2 border-dashed border-blue-600 bg-blue-500/10 pointer-events-none"
                />
              )}
            </div>
          </div>

          <p className="mt-3 text-xs text-slate-500 text-center max-w-2xl">
            {toolMode === 'select' &&
              'Click any staff box to select, drag to reposition, pull corner handles to resize, or click × (or press Delete) to remove a detected staff.'}
            {toolMode === 'draw' && 'Click and drag across the page to draw a new individual staff box.'}
            {toolMode === 'barline' &&
              'Click inside a staff box to add a measure barline tick, or click near an existing red dashed tick to remove it.'}
          </p>
        </div>

        {/* Right Inspector Panel */}
        <aside className="w-72 lg:w-80 bg-white border-l border-slate-200 overflow-y-auto subtle-scroll p-4 space-y-6 shrink-0">
          {/* Score Metadata */}
          <div>
            <h3 className="text-xs font-semibold text-slate-900 mb-2.5">Score Details</h3>
            <div className="space-y-2">
              <input
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  if (titleDraft.trim() && titleDraft !== score.title) {
                    onUpdateScoreMeta({ title: titleDraft.trim() });
                  }
                }}
                placeholder="Score title"
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
              />
              <input
                type="text"
                value={composerDraft}
                onChange={(e) => setComposerDraft(e.target.value)}
                onBlur={() => {
                  if (composerDraft !== (score.composer || '')) {
                    onUpdateScoreMeta({ composer: composerDraft.trim() });
                  }
                }}
                placeholder="Composer (optional)"
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
              />
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Time Signature</label>
                  <select
                    value={`${score.timeSignatureNumerator}/${score.timeSignatureDenominator}`}
                    onChange={(e) => {
                      const [num, den] = e.target.value.split('/').map(Number);
                      onUpdatePlaybackPrefs({
                        timeSignatureNumerator: num,
                        timeSignatureDenominator: den,
                      });
                    }}
                    className="w-full px-2 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                  >
                    {TIME_SIGS.map(([n, d]) => (
                      <option key={`${n}/${d}`} value={`${n}/${d}`}>
                        {n}/{d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Default BPM</label>
                  <input
                    type="number"
                    min={20}
                    max={300}
                    value={score.defaultBpm}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (v >= 20 && v <= 300) {
                        onUpdatePlaybackPrefs({ defaultBpm: v });
                      }
                    }}
                    className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>
            </div>
          </div>

          <hr className="border-slate-100" />

          {/* Instrument Parts */}
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="text-xs font-semibold text-slate-900">Instrument Parts</h3>
              {instruments.length > 0 && currentStaves.length > 0 && (
                <button
                  type="button"
                  onClick={handleAssignAlternating}
                  title="Assign staves top-to-bottom cycling through parts"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
                >
                  <Wand2 className="w-3 h-3" />
                  Auto-assign
                </button>
              )}
            </div>

            <div className="space-y-1.5 mb-3">
              {instruments.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Add instrument parts below or run AI Identify Parts to create them automatically.
                </p>
              ) : (
                instruments.map((inst, idx) => (
                  <div
                    key={inst.id}
                    className="flex items-center gap-2 px-2 py-1.5 bg-slate-50 border border-slate-200/80 rounded-lg"
                  >
                    <button
                      type="button"
                      title="Cycle color"
                      onClick={() => {
                        const cur = PART_PALETTE.indexOf(inst.color as (typeof PART_PALETTE)[number]);
                        const next = PART_PALETTE[(cur + 1) % PART_PALETTE.length];
                        onUpdateInstrument({ ...inst, color: next });
                      }}
                      style={{ backgroundColor: inst.color }}
                      className="w-3.5 h-3.5 rounded-full shrink-0 cursor-pointer ring-1 ring-black/10"
                    />
                    <input
                      type="text"
                      defaultValue={inst.name}
                      onBlur={(e) => {
                        const val = e.target.value.trim();
                        if (val && val !== inst.name) {
                          onUpdateInstrument({ ...inst, name: val, order: idx });
                        }
                      }}
                      className="flex-1 min-w-0 bg-transparent text-xs font-medium text-slate-800 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => onDeleteInstrument(inst.id)}
                      aria-label={`Remove ${inst.name}`}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleAddPartSubmit} className="flex gap-1.5">
              <input
                type="text"
                value={newInstName}
                onChange={(e) => setNewInstName(e.target.value)}
                placeholder="Add part (e.g. Flute, Piano RH)"
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
              />
              <button
                type="submit"
                disabled={!newInstName.trim()}
                className="inline-flex items-center justify-center px-2.5 py-1.5 bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>

          <hr className="border-slate-100" />

          {/* Selected Staff Inspector */}
          <div>
            <h3 className="text-xs font-semibold text-slate-900 mb-2.5">Selected Staff</h3>
            {!selectedStaff ? (
              <p className="text-xs text-slate-500">
                Select a staff rectangle on the page to assign its instrument, tune left-margin trim,
                or adjust measure barlines.
              </p>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Assigned Instrument</label>
                  <select
                    value={selectedStaff.instrumentId || ''}
                    onChange={(e) =>
                      updateStaff(selectedStaff.id, { instrumentId: e.target.value || undefined })
                    }
                    className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                  >
                    <option value="">Unassigned</option>
                    {instruments.map((inst) => (
                      <option key={inst.id} value={inst.id}>
                        {inst.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
                    <span>Left Trim (hide repeated clef)</span>
                    <span className="font-mono tabular-nums">
                      {Math.round((selectedStaff.trimLeftRatio ?? 0) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.3}
                    step={0.01}
                    value={selectedStaff.trimLeftRatio ?? 0}
                    onChange={(e) =>
                      updateStaff(selectedStaff.id, { trimLeftRatio: Number(e.target.value) })
                    }
                    className="w-full studio-slider"
                  />
                </div>

                <div className="flex items-center justify-between text-xs text-slate-600 pt-1">
                  <span className="tabular-nums">
                    {selectedStaff.barlines.length} barline{selectedStaff.barlines.length === 1 ? '' : 's'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleRedetectBarlines(selectedStaff)}
                      className="text-[11px] font-medium text-blue-700 hover:underline cursor-pointer"
                    >
                      Re-detect
                    </button>
                    <button
                      type="button"
                      onClick={() => updateStaff(selectedStaff.id, { barlines: [] })}
                      className="text-[11px] text-slate-500 hover:text-rose-600 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => removeStaff(selectedStaff.id)}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Staff Box
                </button>
              </div>
            )}
          </div>
          <hr className="border-slate-100" />

          {/* Detected Staves on Page List */}
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="text-xs font-semibold text-slate-900">
                Staves on Page {activePageIndex + 1}
              </h3>
              <span className="text-[11px] font-mono tabular-nums text-slate-400">
                {currentStaves.length}
              </span>
            </div>
            {currentStaves.length === 0 ? (
              <p className="text-xs text-slate-500">
                No staves on this page yet. Click Detect Staves or draw a box manually.
              </p>
            ) : (
              <div className="space-y-1">
                {currentStaves.map((staff, idx) => {
                  const inst = getInstrument(staff.instrumentId);
                  const color = inst?.color || '#64748B';
                  const isSelected = staff.id === selectedStaffId;
                  const label = inst ? inst.name : staff.detectedLabel || 'Unassigned';
                  return (
                    <div
                      key={staff.id}
                      onClick={() => setSelectedStaffId(staff.id)}
                      className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50 border-blue-200 text-blue-900'
                          : 'bg-slate-50/70 border-transparent hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          style={{ backgroundColor: color }}
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                        />
                        <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                          {idx + 1}
                        </span>
                        <span className="text-xs font-medium truncate">{label}</span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeStaff(staff.id);
                        }}
                        title={`Delete staff ${idx + 1}`}
                        aria-label={`Delete staff ${idx + 1} (${label})`}
                        className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { auth, signInWithGoogle, signOutUser, testConnection } from './lib/firebase';
import {
  cachePdfBytes,
  getCachedPdfBytes,
  deleteCachedPdfBytes,
  computePdfFingerprint,
} from './lib/pdfCache';
import {
  makeSafeId,
  listUserScores,
  loadScoreDetails,
  createScore,
  updateScoreMeta,
  updateScorePlaybackPrefs,
  updateScorePdfAttachment,
  upsertInstrument,
  deleteInstrument,
  savePageAnnotation,
  deleteScoreCascade,
} from './lib/scoreService';
import {
  loadPdfDocument,
  renderPdfPageToCanvas,
  detectStavesFromCanvas,
  detectBarlinesInStaff,
} from './lib/pdfEngine';
import { generateSampleScorePdfBytes } from './lib/samplePdf';
import {
  PART_PALETTE,
  type AppView,
  type ScoreDoc,
  type InstrumentDoc,
  type PageAnnotationDoc,
  type StaffBox,
  type AnalyzedStaffResponse,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopHeader } from './components/TopHeader';
import { LibraryView } from './components/LibraryView';
import { CropEditor } from './components/CropEditor';
import { RibbonPlayer } from './components/RibbonPlayer';
import { MissingPdfPrompt } from './components/MissingPdfPrompt';

function cleanTitleFromFilename(name: string): string {
  return name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 120) || 'Untitled Score';
}

function StudioApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [activeView, setActiveView] = useState<AppView>('library');
  const [scores, setScores] = useState<ScoreDoc[]>([]);
  const [loadingScores, setLoadingScores] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [busyUploading, setBusyUploading] = useState(false);

  // Active open score state
  const [activeScore, setActiveScore] = useState<ScoreDoc | null>(null);
  const [instruments, setInstruments] = useState<InstrumentDoc[]>([]);
  const [pages, setPages] = useState<PageAnnotationDoc[]>([]);
  const [activeInstrumentId, setActiveInstrumentId] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [missingPdf, setMissingPdf] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'dirty' | 'local'>('saved');

  // Track which page indices already exist in Firestore
  const savedPageIndicesRef = useRef<Set<number>>(new Set());
  const pendingPageTimersRef = useRef<Map<number, number>>(new Map());
  const pendingPrefsTimerRef = useRef<number | null>(null);
  const pendingPrefsRef = useRef<Record<string, unknown>>({});
  const hiddenUploadRef = useRef<HTMLInputElement | null>(null);

  // Boot connection check + Auth listener
  useEffect(() => {
    void testConnection();
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Load user's saved scores when authenticated
  const refreshScores = useCallback(async (uid: string) => {
    setLoadingScores(true);
    setLibraryError(null);
    try {
      const list = await listUserScores(uid);
      setScores(list);
    } catch (err) {
      console.error(err);
      setLibraryError('Unable to load your cloud score library.');
    } finally {
      setLoadingScores(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (user) {
      void refreshScores(user.uid);
    } else {
      setScores([]);
    }
  }, [authReady, user, refreshScores]);

  const handleSignIn = async () => {
    setLibraryError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      console.error('Sign in failed:', err);
      setLibraryError('Sign-in was cancelled or blocked. Please try again.');
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    setActiveScore(null);
    setInstruments([]);
    setPages([]);
    setPdfDoc(null);
    setMissingPdf(false);
    setActiveView('library');
  };

  // Ingest a raw PDF ArrayBuffer (used for both user upload & built-in sample duet)
  const ingestPdfBytes = useCallback(
    async (
      bytes: ArrayBuffer,
      meta: { fileName: string; title?: string; composer?: string; defaultInstrumentNames?: string[]; openTarget?: AppView }
    ) => {
      setBusyUploading(true);
      setLibraryError(null);
      try {
        const loadedPdf = await loadPdfDocument(bytes);
        const fingerprint = await computePdfFingerprint(bytes);
        const scoreId = makeSafeId('sc');
        const pageCount = loadedPdf.numPages;

        // Pre-scan all pages (up to 12 initially) for crisp individual staves + barlines
        const scanLimit = Math.min(pageCount, 12);
        const detectedPages: { pageIndex: number; aspectRatio: number; staves: StaffBox[] }[] = [];
        let totalStaves = 0;

        for (let p = 0; p < scanLimit; p++) {
          const { canvas, aspectRatio } = await renderPdfPageToCanvas(loadedPdf, p, 1200);
          const staves = detectStavesFromCanvas(canvas);
          detectedPages.push({ pageIndex: p, aspectRatio, staves });
          totalStaves += staves.length;
        }

        // Cache original unaltered PDF locally in IndexedDB
        await cachePdfBytes(scoreId, bytes);

        // Determine initial instrument parts
        let partNames: string[] = meta.defaultInstrumentNames ?? [];
        if (partNames.length === 0) {
          const firstCount = detectedPages[0]?.staves.length ?? 0;
          if (firstCount === 1) {
            partNames = ['Main Part'];
          } else if (firstCount === 2) {
            partNames = ['Part 1', 'Part 2'];
          } else if (firstCount > 2) {
            // Guess alternating pair or trio if clean multiple
            const perSystem = firstCount % 2 === 0 ? 2 : firstCount % 3 === 0 ? 3 : 2;
            partNames = Array.from({ length: perSystem }, (_, i) => `Part ${i + 1}`);
          } else {
            partNames = ['Part 1'];
          }
        }

        const isCloud = Boolean(user && user.emailVerified);
        const ownerId = user?.uid ?? 'local_user';

        let scoreDoc: ScoreDoc;
        if (isCloud && user) {
          scoreDoc = await createScore(user.uid, {
            id: scoreId,
            title: meta.title || cleanTitleFromFilename(meta.fileName),
            composer: meta.composer,
            fileName: meta.fileName,
            pdfFingerprint: fingerprint,
            pageCount,
            defaultBpm: 96,
            timeSignatureNumerator: 4,
            timeSignatureDenominator: 4,
            totalStavesDetected: totalStaves,
          });
        } else {
          scoreDoc = {
            id: scoreId,
            ownerId,
            title: meta.title || cleanTitleFromFilename(meta.fileName),
            composer: meta.composer,
            fileName: meta.fileName,
            pdfFingerprint: fingerprint,
            pageCount,
            defaultBpm: 96,
            timeSignatureNumerator: 4,
            timeSignatureDenominator: 4,
            countInBars: 1,
            metronomeEnabled: true,
            metronomeVolume: 0.7,
            trimContinuationMargin: false,
            scrollMode: 'measure',
            totalStavesDetected: totalStaves,
          };
        }

        const createdInstruments: InstrumentDoc[] = [];
        for (let i = 0; i < partNames.length; i++) {
          const instId = makeSafeId('in');
          const color = PART_PALETTE[i % PART_PALETTE.length];
          if (isCloud && user) {
            const saved = await upsertInstrument(
              user.uid,
              scoreId,
              { id: instId, name: partNames[i], color, order: i },
              true
            );
            createdInstruments.push(saved);
          } else {
            createdInstruments.push({
              id: instId,
              ownerId,
              scoreId,
              name: partNames[i],
              color,
              order: i,
            });
          }
        }

        // Assign detected staves cyclically to created parts
        const savedPageSet = new Set<number>();
        const createdPages: PageAnnotationDoc[] = [];
        for (const dp of detectedPages) {
          const assignedStaves = dp.staves.map((s, idx) => ({
            ...s,
            order: idx,
            instrumentId: createdInstruments[idx % createdInstruments.length]?.id,
          }));
          if (isCloud && user) {
            const savedPage = await savePageAnnotation(
              user.uid,
              scoreId,
              { pageIndex: dp.pageIndex, aspectRatio: dp.aspectRatio, staves: assignedStaves },
              false
            );
            savedPageSet.add(dp.pageIndex);
            createdPages.push(savedPage);
          } else {
            createdPages.push({
              id: `page_${dp.pageIndex}`,
              ownerId,
              scoreId,
              pageIndex: dp.pageIndex,
              aspectRatio: dp.aspectRatio,
              staves: assignedStaves,
            });
          }
        }

        savedPageIndicesRef.current = savedPageSet;
        setActiveScore(scoreDoc);
        setInstruments(createdInstruments);
        setPages(createdPages);
        setActiveInstrumentId(createdInstruments[0]?.id ?? null);
        setPdfDoc(loadedPdf);
        setMissingPdf(false);
        setSaveState(isCloud ? 'saved' : 'local');
        setActiveView(meta.openTarget ?? 'editor');

        if (isCloud && user) {
          setScores((prev) => [scoreDoc, ...prev.filter((s) => s.id !== scoreDoc.id)]);
        }
      } catch (err) {
        console.error('PDF ingestion failed:', err);
        setLibraryError(err instanceof Error ? err.message : 'Could not read that PDF file.');
      } finally {
        setBusyUploading(false);
      }
    },
    [user]
  );

  const handleUploadFile = async (file: File) => {
    const bytes = await file.arrayBuffer();
    await ingestPdfBytes(bytes, { fileName: file.name, openTarget: 'editor' });
  };

  const handleLoadSamplePdf = async () => {
    const bytes = generateSampleScorePdfBytes();
    await ingestPdfBytes(bytes, {
      fileName: 'Morning-Duet-in-G.pdf',
      title: 'Morning Duet in G',
      composer: 'Sample Chamber Exercise',
      defaultInstrumentNames: ['Violin I', 'Cello'],
      openTarget: 'player',
    });
  };

  const handleOpenScore = async (score: ScoreDoc, target: 'editor' | 'player') => {
    if (!user) return;
    setLibraryError(null);
    try {
      const details = await loadScoreDetails(user.uid, score.id);
      if (!details) {
        setLibraryError('This score could not be found in the cloud.');
        return;
      }

      savedPageIndicesRef.current = new Set(details.pages.map((p) => p.pageIndex));
      setActiveScore(details.score);
      setInstruments(details.instruments);
      setPages(details.pages);
      setActiveInstrumentId(details.score.lastInstrumentId ?? details.instruments[0]?.id ?? null);
      setSaveState('saved');

      const cached = await getCachedPdfBytes(score.id);
      if (cached) {
        const doc = await loadPdfDocument(cached);
        setPdfDoc(doc);
        setMissingPdf(false);
      } else {
        setPdfDoc(null);
        setMissingPdf(true);
      }
      setActiveView(target);
    } catch (err) {
      console.error(err);
      setLibraryError('Failed to open score from the cloud.');
    }
  };

  const handleAttachMissingPdf = async (file: File) => {
    if (!activeScore) return;
    try {
      const bytes = await file.arrayBuffer();
      const loaded = await loadPdfDocument(bytes);
      const fingerprint = await computePdfFingerprint(bytes);
      await cachePdfBytes(activeScore.id, bytes);
      setPdfDoc(loaded);
      setMissingPdf(false);

      if (user && user.emailVerified && activeScore.ownerId === user.uid) {
        await updateScorePdfAttachment(user.uid, activeScore.id, {
          pdfFingerprint: fingerprint,
          fileName: file.name,
          pageCount: loaded.numPages,
        });
        setActiveScore((prev) =>
          prev ? { ...prev, pdfFingerprint: fingerprint, fileName: file.name, pageCount: loaded.numPages } : prev
        );
      }
    } catch (err) {
      console.error(err);
      setLibraryError('Could not load that PDF file.');
    }
  };

  const handleDeleteScore = async (score: ScoreDoc) => {
    if (!user) return;
    try {
      await deleteScoreCascade(user.uid, score.id);
      await deleteCachedPdfBytes(score.id).catch(() => {});
      setScores((prev) => prev.filter((s) => s.id !== score.id));
      if (activeScore?.id === score.id) {
        setActiveScore(null);
        setPdfDoc(null);
        setInstruments([]);
        setPages([]);
        setActiveView('library');
      }
    } catch (err) {
      console.error(err);
      setLibraryError('Failed to delete score.');
    }
  };

  // Update Score Metadata
  const handleUpdateScoreMeta = async (updates: { title?: string; composer?: string }) => {
    if (!activeScore) return;
    const nextScore = { ...activeScore, ...updates };
    setActiveScore(nextScore);
    setScores((prev) => prev.map((s) => (s.id === nextScore.id ? nextScore : s)));

    if (user && user.emailVerified && activeScore.ownerId === user.uid) {
      setSaveState('saving');
      await updateScoreMeta(user.uid, activeScore.id, updates);
      setSaveState('saved');
    }
  };

  // Debounced Playback Prefs Update (avoids Firestore write spam on sliders)
  const handleUpdatePlaybackPrefs = useCallback(
    (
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
          | 'lastInstrumentId'
        >
      >
    ) => {
      if (!activeScore) return;
      setActiveScore((prev) => (prev ? { ...prev, ...prefs } : prev));
      setScores((prev) => prev.map((s) => (s.id === activeScore.id ? { ...s, ...prefs } : s)));

      if (!user || !user.emailVerified || activeScore.ownerId !== user.uid) return;

      pendingPrefsRef.current = { ...pendingPrefsRef.current, ...prefs };
      setSaveState('dirty');
      if (pendingPrefsTimerRef.current !== null) {
        window.clearTimeout(pendingPrefsTimerRef.current);
      }
      const scoreId = activeScore.id;
      const uid = user.uid;
      pendingPrefsTimerRef.current = window.setTimeout(async () => {
        const batch = { ...pendingPrefsRef.current };
        pendingPrefsRef.current = {};
        setSaveState('saving');
        try {
          await updateScorePlaybackPrefs(uid, scoreId, batch);
          setSaveState('saved');
        } catch (err) {
          console.error(err);
          setSaveState('dirty');
        }
      }, 1100);
    },
    [activeScore, user]
  );

  // Instrument CRUD
  const handleAddInstrument = async (
    name: string,
    color?: string,
    clef?: string
  ): Promise<InstrumentDoc> => {
    const scoreId = activeScore?.id ?? 'local';
    const instId = makeSafeId('in');
    const chosenColor = color || PART_PALETTE[instruments.length % PART_PALETTE.length];
    const order = instruments.length;
    const isCloud = Boolean(user && user.emailVerified && activeScore?.ownerId === user.uid);

    let created: InstrumentDoc;
    if (isCloud && user && activeScore) {
      setSaveState('saving');
      created = await upsertInstrument(
        user.uid,
        activeScore.id,
        { id: instId, name, color: chosenColor, clef, order },
        true
      );
      setSaveState('saved');
    } else {
      created = {
        id: instId,
        ownerId: user?.uid ?? 'local_user',
        scoreId,
        name,
        color: chosenColor,
        clef,
        order,
      };
    }
    setInstruments((prev) => [...prev, created]);
    if (!activeInstrumentId) setActiveInstrumentId(created.id);
    return created;
  };

  const handleUpdateInstrument = async (inst: InstrumentDoc) => {
    setInstruments((prev) => prev.map((i) => (i.id === inst.id ? inst : i)));
    if (user && user.emailVerified && activeScore && activeScore.ownerId === user.uid) {
      setSaveState('saving');
      await upsertInstrument(
        user.uid,
        activeScore.id,
        { id: inst.id, name: inst.name, color: inst.color, clef: inst.clef, order: inst.order },
        false
      );
      setSaveState('saved');
    }
  };

  const handleDeleteInstrument = async (instId: string) => {
    setInstruments((prev) => prev.filter((i) => i.id !== instId));
    if (activeInstrumentId === instId) {
      const remaining = instruments.filter((i) => i.id !== instId);
      setActiveInstrumentId(remaining[0]?.id ?? null);
    }
    // Unassign staves pointing to this deleted part
    setPages((prev) =>
      prev.map((p) => {
        if (!p.staves.some((s) => s.instrumentId === instId)) return p;
        const cleaned = p.staves.map((s) =>
          s.instrumentId === instId ? { ...s, instrumentId: undefined } : s
        );
        schedulePageSave(p.pageIndex, p.aspectRatio, cleaned);
        return { ...p, staves: cleaned };
      })
    );
    if (user && user.emailVerified && activeScore && activeScore.ownerId === user.uid) {
      await deleteInstrument(user.uid, activeScore.id, instId);
    }
  };

  // Debounced Page Annotation Save (smooth dragging with zero write spam!)
  const schedulePageSave = useCallback(
    (pageIndex: number, aspectRatio: number, staves: StaffBox[]) => {
      if (!user || !user.emailVerified || !activeScore || activeScore.ownerId !== user.uid) return;

      setSaveState('dirty');
      const existingTimer = pendingPageTimersRef.current.get(pageIndex);
      if (existingTimer) window.clearTimeout(existingTimer);

      const scoreId = activeScore.id;
      const uid = user.uid;
      const t = window.setTimeout(async () => {
        pendingPageTimersRef.current.delete(pageIndex);
        setSaveState('saving');
        try {
          const existsInCloud = savedPageIndicesRef.current.has(pageIndex);
          await savePageAnnotation(uid, scoreId, { pageIndex, aspectRatio, staves }, existsInCloud);
          savedPageIndicesRef.current.add(pageIndex);
          setSaveState('saved');
        } catch (err) {
          console.error(err);
          setSaveState('dirty');
        }
      }, 950);
      pendingPageTimersRef.current.set(pageIndex, t);
    },
    [user, activeScore]
  );

  const handleUpdatePage = useCallback(
    (pageIndex: number, aspectRatio: number, staves: StaffBox[]) => {
      setPages((prev) => {
        const idx = prev.findIndex((p) => p.pageIndex === pageIndex);
        let nextPages: PageAnnotationDoc[];
        if (idx >= 0) {
          nextPages = prev.map((p) => (p.pageIndex === pageIndex ? { ...p, aspectRatio, staves } : p));
        } else {
          nextPages = [
            ...prev,
            {
              id: `page_${pageIndex}`,
              ownerId: user?.uid ?? 'local_user',
              scoreId: activeScore?.id ?? 'local',
              pageIndex,
              aspectRatio,
              staves,
            },
          ].sort((a, b) => a.pageIndex - b.pageIndex);
        }

        const total = nextPages.reduce((sum, p) => sum + p.staves.length, 0);
        setActiveScore((s) => (s ? { ...s, totalStavesDetected: total } : s));
        if (user && user.emailVerified && activeScore && activeScore.ownerId === user.uid) {
          void updateScoreMeta(user.uid, activeScore.id, { totalStavesDetected: total }).catch(() => {});
        }
        return nextPages;
      });
      schedulePageSave(pageIndex, aspectRatio, staves);
    },
    [activeScore, user, schedulePageSave]
  );

  // Merge AI Vision staff detection & instrument names into score state
  const handleApplyAiResult = async (
    pageIndex: number,
    aspectRatio: number,
    result: AnalyzedStaffResponse
  ) => {
    // Optionally fill score metadata if still generic
    if (result.suggestedTitle && activeScore && activeScore.title.startsWith('Untitled')) {
      await handleUpdateScoreMeta({ title: result.suggestedTitle });
    }
    if (result.suggestedComposer && activeScore && !activeScore.composer) {
      await handleUpdateScoreMeta({ composer: result.suggestedComposer });
    }
    if (result.timeSignatureNumerator && result.timeSignatureDenominator && activeScore) {
      handleUpdatePlaybackPrefs({
        timeSignatureNumerator: result.timeSignatureNumerator,
        timeSignatureDenominator: result.timeSignatureDenominator,
      });
    }

    // Match or create Instrument parts
    const workingInsts = [...instruments];
    const resolveInstrumentId = async (label: string, clef?: string): Promise<string> => {
      const clean = label.trim() || 'Part 1';
      const found = workingInsts.find((i) => i.name.toLowerCase() === clean.toLowerCase());
      if (found) return found.id;
      const created = await handleAddInstrument(clean, PART_PALETTE[workingInsts.length % PART_PALETTE.length], clef);
      workingInsts.push(created);
      return created.id;
    };

    // Re-render page briefly so we can detect crisp vertical barlines inside each AI box
    let pageCanvas: HTMLCanvasElement | null = null;
    if (pdfDoc) {
      const rendered = await renderPdfPageToCanvas(pdfDoc, pageIndex, 1300);
      pageCanvas = rendered.canvas;
    }

    const mappedStaves: StaffBox[] = [];
    for (let i = 0; i < result.staves.length; i++) {
      const aiStaff = result.staves[i];
      const instId = await resolveInstrumentId(aiStaff.label, aiStaff.clef);
      const box: StaffBox = {
        id: makeSafeId('st'),
        instrumentId: instId,
        detectedLabel: aiStaff.label,
        x: Number(aiStaff.xLeft.toFixed(4)),
        y: Number(aiStaff.yTop.toFixed(4)),
        width: Number(Math.max(0.05, aiStaff.xRight - aiStaff.xLeft).toFixed(4)),
        height: Number(Math.max(0.025, aiStaff.yBottom - aiStaff.yTop).toFixed(4)),
        order: i,
        trimLeftRatio: i > 0 ? 0.08 : 0,
        barlines: [],
      };
      if (pageCanvas) {
        box.barlines = detectBarlinesInStaff(pageCanvas, box);
      }
      mappedStaves.push(box);
    }

    handleUpdatePage(pageIndex, aspectRatio, mappedStaves);
    if (workingInsts.length > 0 && !activeInstrumentId) {
      setActiveInstrumentId(workingInsts[0].id);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#f4f6f9]">
      <input
        ref={hiddenUploadRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleUploadFile(f);
          e.target.value = '';
        }}
      />

      <TopHeader
        activeView={activeView}
        hasActiveScore={Boolean(activeScore)}
        user={user}
        onNavigate={(v) => setActiveView(v)}
        onUploadClick={() => hiddenUploadRef.current?.click()}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />

      {activeView === 'library' && (
        <LibraryView
          user={user}
          authReady={authReady}
          scores={scores}
          loading={loadingScores}
          busyUploading={busyUploading}
          error={libraryError}
          onSignIn={handleSignIn}
          onUploadFile={handleUploadFile}
          onLoadSamplePdf={handleLoadSamplePdf}
          onOpenScore={handleOpenScore}
          onDeleteScore={handleDeleteScore}
        />
      )}

      {activeView !== 'library' && activeScore && missingPdf && (
        <MissingPdfPrompt
          score={activeScore}
          onAttachFile={handleAttachMissingPdf}
          onBack={() => setActiveView('library')}
        />
      )}

      {activeView === 'editor' && activeScore && pdfDoc && !missingPdf && (
        <CropEditor
          score={activeScore}
          pdfDoc={pdfDoc}
          instruments={instruments}
          pages={pages}
          saveState={saveState}
          onUpdateScoreMeta={handleUpdateScoreMeta}
          onUpdatePlaybackPrefs={handleUpdatePlaybackPrefs}
          onAddInstrument={handleAddInstrument}
          onUpdateInstrument={handleUpdateInstrument}
          onDeleteInstrument={handleDeleteInstrument}
          onUpdatePage={handleUpdatePage}
          onApplyAiResult={handleApplyAiResult}
          onOpenPlayer={() => setActiveView('player')}
        />
      )}

      {activeView === 'player' && activeScore && pdfDoc && !missingPdf && (
        <RibbonPlayer
          score={activeScore}
          pdfDoc={pdfDoc}
          instruments={instruments}
          pages={pages}
          activeInstrumentId={activeInstrumentId}
          onSelectInstrument={(id) => {
            setActiveInstrumentId(id);
            handleUpdatePlaybackPrefs({ lastInstrumentId: id });
          }}
          onUpdatePlaybackPrefs={handleUpdatePlaybackPrefs}
          onOpenEditor={() => setActiveView('editor')}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StudioApp />
    </ErrorBoundary>
  );
}

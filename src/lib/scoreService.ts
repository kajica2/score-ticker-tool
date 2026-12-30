import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  SCORE_LIMITS,
  type ScoreDoc,
  type InstrumentDoc,
  type PageAnnotationDoc,
  type StaffBox,
  type ScrollMode,
} from '../types';

export function makeSafeId(prefix = 'id'): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  return `${prefix}_${rand}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function sanitizeStaff(staff: StaffBox, idx: number): StaffBox {
  const x = clamp(staff.x, 0, 0.99);
  const y = clamp(staff.y, 0, 0.99);
  const width = clamp(staff.width, 0.01, 1 - x);
  const height = clamp(staff.height, 0.01, 1 - y);
  const barlines = Array.from(
    new Set(
      (staff.barlines || [])
        .map((b) => Number(clamp(b, 0, 1).toFixed(4)))
        .sort((a, b) => a - b)
    )
  ).slice(0, SCORE_LIMITS.maxBarlinesPerStaff);

  const out: StaffBox = {
    id: staff.id && /^[a-zA-Z0-9_\-]+$/.test(staff.id) ? staff.id.slice(0, 128) : makeSafeId('st'),
    x: Number(x.toFixed(4)),
    y: Number(y.toFixed(4)),
    width: Number(width.toFixed(4)),
    height: Number(height.toFixed(4)),
    order: clamp(Math.round(staff.order ?? idx), 0, 200),
    barlines,
  };
  if (staff.instrumentId) {
    out.instrumentId = staff.instrumentId.slice(0, 128);
  }
  if (typeof staff.trimLeftRatio === 'number') {
    out.trimLeftRatio = Number(clamp(staff.trimLeftRatio, 0, 0.45).toFixed(4));
  }
  if (staff.detectedLabel) {
    out.detectedLabel = staff.detectedLabel.slice(0, SCORE_LIMITS.instrumentNameMax);
  }
  return out;
}

export async function listUserScores(userId: string): Promise<ScoreDoc[]> {
  const path = `users/${userId}/scores`;
  try {
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ScoreDoc, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadScoreDetails(
  userId: string,
  scoreId: string
): Promise<{ score: ScoreDoc; instruments: InstrumentDoc[]; pages: PageAnnotationDoc[] } | null> {
  const scorePath = `users/${userId}/scores/${scoreId}`;
  try {
    const scoreSnap = await getDoc(doc(db, scorePath));
    if (!scoreSnap.exists()) return null;
    const score = { id: scoreSnap.id, ...(scoreSnap.data() as Omit<ScoreDoc, 'id'>) };

    const instPath = `${scorePath}/instruments`;
    const instSnap = await getDocs(query(collection(db, instPath), orderBy('order', 'asc'), limit(100)));
    const instruments = instSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<InstrumentDoc, 'id'>),
    }));

    const pagesPath = `${scorePath}/pages`;
    const pagesSnap = await getDocs(query(collection(db, pagesPath), orderBy('pageIndex', 'asc'), limit(200)));
    const pages = pagesSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<PageAnnotationDoc, 'id'>),
    }));

    return { score, instruments, pages };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, scorePath);
  }
}

export async function createScore(
  userId: string,
  payload: {
    id: string;
    title: string;
    composer?: string;
    fileName: string;
    pdfFingerprint: string;
    pageCount: number;
    defaultBpm?: number;
    timeSignatureNumerator?: number;
    timeSignatureDenominator?: number;
    totalStavesDetected?: number;
  }
): Promise<ScoreDoc> {
  const path = `users/${userId}/scores/${payload.id}`;
  try {
    const cleanTitle = payload.title.trim().slice(0, SCORE_LIMITS.titleMax) || 'Untitled Score';
    const docData: Record<string, unknown> = {
      ownerId: userId,
      title: cleanTitle,
      fileName: payload.fileName.trim().slice(0, SCORE_LIMITS.fileNameMax) || 'score.pdf',
      pdfFingerprint: payload.pdfFingerprint.slice(0, 128),
      pageCount: clamp(Math.round(payload.pageCount), 1, 500),
      defaultBpm: clamp(Math.round(payload.defaultBpm ?? 96), SCORE_LIMITS.bpmMin, SCORE_LIMITS.bpmMax),
      timeSignatureNumerator: clamp(Math.round(payload.timeSignatureNumerator ?? 4), 1, 32),
      timeSignatureDenominator: [1, 2, 4, 8, 16].includes(payload.timeSignatureDenominator ?? 4)
        ? payload.timeSignatureDenominator ?? 4
        : 4,
      countInBars: 1,
      metronomeEnabled: true,
      metronomeVolume: 0.7,
      trimContinuationMargin: false,
      scrollMode: 'measure' as ScrollMode,
      totalStavesDetected: clamp(Math.round(payload.totalStavesDetected ?? 0), 0, 10000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.composer?.trim()) {
      docData.composer = payload.composer.trim().slice(0, SCORE_LIMITS.composerMax);
    }
    await setDoc(doc(db, path), docData);
    return {
      id: payload.id,
      ...(docData as Omit<ScoreDoc, 'id'>),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateScoreMeta(
  userId: string,
  scoreId: string,
  updates: { title?: string; composer?: string; totalStavesDetected?: number }
): Promise<void> {
  const path = `users/${userId}/scores/${scoreId}`;
  try {
    const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.title !== undefined) {
      clean.title = updates.title.trim().slice(0, SCORE_LIMITS.titleMax) || 'Untitled Score';
    }
    if (updates.composer !== undefined) {
      clean.composer = updates.composer.trim().slice(0, SCORE_LIMITS.composerMax);
    }
    if (updates.totalStavesDetected !== undefined) {
      clean.totalStavesDetected = clamp(Math.round(updates.totalStavesDetected), 0, 10000);
    }
    await updateDoc(doc(db, path), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateScorePlaybackPrefs(
  userId: string,
  scoreId: string,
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
): Promise<void> {
  const path = `users/${userId}/scores/${scoreId}`;
  try {
    const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (prefs.defaultBpm !== undefined) {
      clean.defaultBpm = clamp(Math.round(prefs.defaultBpm), SCORE_LIMITS.bpmMin, SCORE_LIMITS.bpmMax);
    }
    if (prefs.timeSignatureNumerator !== undefined) {
      clean.timeSignatureNumerator = clamp(Math.round(prefs.timeSignatureNumerator), 1, 32);
    }
    if (prefs.timeSignatureDenominator !== undefined && [1, 2, 4, 8, 16].includes(prefs.timeSignatureDenominator)) {
      clean.timeSignatureDenominator = prefs.timeSignatureDenominator;
    }
    if (prefs.countInBars !== undefined) {
      clean.countInBars = clamp(Math.round(prefs.countInBars), 0, 4);
    }
    if (prefs.metronomeEnabled !== undefined) {
      clean.metronomeEnabled = Boolean(prefs.metronomeEnabled);
    }
    if (prefs.metronomeVolume !== undefined) {
      clean.metronomeVolume = Number(clamp(prefs.metronomeVolume, 0, 1).toFixed(2));
    }
    if (prefs.trimContinuationMargin !== undefined) {
      clean.trimContinuationMargin = Boolean(prefs.trimContinuationMargin);
    }
    if (prefs.scrollMode === 'measure' || prefs.scrollMode === 'constant') {
      clean.scrollMode = prefs.scrollMode;
    }
    if (prefs.lastInstrumentId !== undefined) {
      clean.lastInstrumentId = prefs.lastInstrumentId.slice(0, 128);
    }
    await updateDoc(doc(db, path), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateScorePdfAttachment(
  userId: string,
  scoreId: string,
  info: { pdfFingerprint: string; fileName: string; pageCount: number }
): Promise<void> {
  const path = `users/${userId}/scores/${scoreId}`;
  try {
    await updateDoc(doc(db, path), {
      pdfFingerprint: info.pdfFingerprint.slice(0, 128),
      fileName: info.fileName.trim().slice(0, SCORE_LIMITS.fileNameMax),
      pageCount: clamp(Math.round(info.pageCount), 1, 500),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertInstrument(
  userId: string,
  scoreId: string,
  inst: { id: string; name: string; color: string; clef?: string; order: number },
  isNew: boolean
): Promise<InstrumentDoc> {
  const path = `users/${userId}/scores/${scoreId}/instruments/${inst.id}`;
  try {
    const cleanName = inst.name.trim().slice(0, SCORE_LIMITS.instrumentNameMax) || 'Part';
    const cleanColor = /^#[0-9a-fA-F]{6}$/.test(inst.color) ? inst.color : '#1D4ED8';
    const cleanOrder = clamp(Math.round(inst.order), 0, 200);
    if (isNew) {
      const data: Record<string, unknown> = {
        ownerId: userId,
        scoreId,
        name: cleanName,
        color: cleanColor,
        order: cleanOrder,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (inst.clef?.trim()) {
        data.clef = inst.clef.trim().slice(0, SCORE_LIMITS.clefMax);
      }
      await setDoc(doc(db, path), data);
    } else {
      const data: Record<string, unknown> = {
        name: cleanName,
        color: cleanColor,
        order: cleanOrder,
        updatedAt: serverTimestamp(),
      };
      if (inst.clef !== undefined) {
        data.clef = inst.clef.trim().slice(0, SCORE_LIMITS.clefMax);
      }
      await updateDoc(doc(db, path), data);
    }
    return {
      id: inst.id,
      ownerId: userId,
      scoreId,
      name: cleanName,
      color: cleanColor,
      clef: inst.clef,
      order: cleanOrder,
    };
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteInstrument(
  userId: string,
  scoreId: string,
  instrumentId: string
): Promise<void> {
  const path = `users/${userId}/scores/${scoreId}/instruments/${instrumentId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function savePageAnnotation(
  userId: string,
  scoreId: string,
  page: { pageIndex: number; aspectRatio: number; staves: StaffBox[] },
  existsInCloud: boolean
): Promise<PageAnnotationDoc> {
  const pageId = `page_${page.pageIndex}`;
  const path = `users/${userId}/scores/${scoreId}/pages/${pageId}`;
  const cleanStaves = page.staves
    .slice(0, SCORE_LIMITS.maxStavesPerPage)
    .map((s, idx) => sanitizeStaff(s, idx));
  const aspectRatio = clamp(Number(page.aspectRatio.toFixed(4)), 0.25, 4.5);

  try {
    if (existsInCloud) {
      await updateDoc(doc(db, path), {
        aspectRatio,
        staves: cleanStaves,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, path), {
        ownerId: userId,
        scoreId,
        pageIndex: clamp(Math.round(page.pageIndex), 0, 500),
        aspectRatio,
        staves: cleanStaves,
        updatedAt: serverTimestamp(),
      });
    }
    return {
      id: pageId,
      ownerId: userId,
      scoreId,
      pageIndex: page.pageIndex,
      aspectRatio,
      staves: cleanStaves,
    };
  } catch (error) {
    handleFirestoreError(error, existsInCloud ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteScoreCascade(
  userId: string,
  scoreId: string
): Promise<void> {
  const scorePath = `users/${userId}/scores/${scoreId}`;
  try {
    const instSnap = await getDocs(query(collection(db, `${scorePath}/instruments`), limit(200)));
    const pageSnap = await getDocs(query(collection(db, `${scorePath}/pages`), limit(250)));
    const batch = writeBatch(db);
    instSnap.docs.forEach((d) => batch.delete(d.ref));
    pageSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, scorePath));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, scorePath);
  }
}

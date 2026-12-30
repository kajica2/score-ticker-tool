export type ScrollMode = 'measure' | 'constant';

export type AppView = 'library' | 'editor' | 'player';

export const SCORE_LIMITS = {
  titleMax: 140,
  composerMax: 100,
  fileNameMax: 200,
  instrumentNameMax: 64,
  clefMax: 24,
  bpmMin: 20,
  bpmMax: 300,
  maxStavesPerPage: 40,
  maxBarlinesPerStaff: 128,
} as const;

export const PART_PALETTE = [
  '#1D4ED8', // Cobalt Blue
  '#0F766E', // Deep Teal
  '#B45309', // Warm Amber
  '#6D28D9', // Royal Violet
  '#BE123C', // Rose Crimson
  '#15803D', // Forest Green
  '#4338CA', // Indigo
  '#9A3412', // Burnt Sienna
] as const;

export interface StaffBox {
  id: string;
  instrumentId?: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  width: number; // normalized 0..1
  height: number; // normalized 0..1
  order: number;
  trimLeftRatio?: number; // 0..0.45 to hide repeated clef/key on continuation staves
  barlines: number[]; // normalized 0..1 x positions relative to staff box width
  detectedLabel?: string;
}

export interface InstrumentDoc {
  id: string;
  ownerId: string;
  scoreId: string;
  name: string;
  color: string;
  clef?: string;
  order: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PageAnnotationDoc {
  id: string;
  ownerId: string;
  scoreId: string;
  pageIndex: number;
  aspectRatio: number; // width / height
  staves: StaffBox[];
  updatedAt?: unknown;
}

export interface ScoreDoc {
  id: string;
  ownerId: string;
  title: string;
  composer?: string;
  fileName: string;
  pdfFingerprint?: string;
  pageCount: number;
  defaultBpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  countInBars: number;
  metronomeEnabled: boolean;
  metronomeVolume: number;
  trimContinuationMargin: boolean;
  scrollMode: ScrollMode;
  lastInstrumentId?: string;
  totalStavesDetected?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ScoreBundle {
  score: ScoreDoc;
  instruments: InstrumentDoc[];
  pages: PageAnnotationDoc[];
}

export interface AnalyzedStaffResponse {
  staves: {
    label: string;
    clef?: string;
    xLeft: number;
    yTop: number;
    xRight: number;
    yBottom: number;
  }[];
  suggestedTitle?: string;
  suggestedComposer?: string;
  timeSignatureNumerator?: number;
  timeSignatureDenominator?: number;
}

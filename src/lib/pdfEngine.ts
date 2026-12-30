import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { StaffBox } from '../types';
import { makeSafeId } from './scoreService';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export async function loadPdfDocument(bytes: ArrayBuffer): Promise<PDFDocumentProxy> {
  // Pass a copy so pdf.js worker transfer never detaches the caller's cached buffer
  const copy = new Uint8Array(bytes.slice(0));
  const loadingTask = pdfjsLib.getDocument({ data: copy });
  return loadingTask.promise;
}

export async function renderPdfPageToCanvas(
  pdf: PDFDocumentProxy,
  pageIndex: number,
  targetWidth = 1400
): Promise<{ canvas: HTMLCanvasElement; aspectRatio: number }> {
  const page = await pdf.getPage(pageIndex + 1);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(3.5, Math.max(0.4, targetWidth / baseViewport.width));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for PDF page.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas,
  }).promise;

  return {
    canvas,
    aspectRatio: baseViewport.width / baseViewport.height,
  };
}

export function captureSnapshotForAi(canvas: HTMLCanvasElement, maxWidth = 1280): string {
  const scale = Math.min(1, maxWidth / canvas.width);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(canvas.width * scale));
  out.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = out.getContext('2d');
  if (!ctx) return canvas.toDataURL('image/jpeg', 0.82);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.84);
}

/**
 * Fast client-side horizontal projection detector for 5-line musical staves.
 * Separates EVERY individual staff (including piano RH/LH and SATB parts).
 */
export function detectStavesFromCanvas(canvas: HTMLCanvasElement): StaffBox[] {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 50 || h < 50) return [];

  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;

  // Sample horizontal darkness inside the inner 76% of page width
  const xStart = Math.floor(w * 0.12);
  const xEnd = Math.floor(w * 0.88);
  const span = Math.max(1, xEnd - xStart);

  const rowDark = new Float32Array(h);
  let maxRowDark = 0;

  for (let y = 0; y < h; y++) {
    let dark = 0;
    const rowOffset = y * w * 4;
    for (let x = xStart; x < xEnd; x += 1) {
      const idx = rowOffset + x * 4;
      const lum = data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
      if (lum < 185) dark += 1;
    }
    const frac = dark / span;
    rowDark[y] = frac;
    if (frac > maxRowDark) maxRowDark = frac;
  }

  if (maxRowDark < 0.22) {
    return [];
  }

  const threshold = Math.max(0.24, maxRowDark * 0.48);

  // Merge contiguous dark rows into crisp horizontal line centers
  const lineCenters: number[] = [];
  let inRun = false;
  let runStart = 0;
  for (let y = 0; y < h; y++) {
    if (rowDark[y] >= threshold && !inRun) {
      inRun = true;
      runStart = y;
    } else if (rowDark[y] < threshold && inRun) {
      inRun = false;
      const runLen = y - runStart;
      // Ignore very thick solid banners/images
      if (runLen <= Math.max(8, h * 0.012)) {
        lineCenters.push((runStart + y - 1) / 2);
      }
    }
  }
  if (inRun && h - runStart <= Math.max(8, h * 0.012)) {
    lineCenters.push((runStart + h - 1) / 2);
  }

  if (lineCenters.length < 4) return [];

  // Estimate dominant staff-line spacing from smaller gaps
  const candidateGaps: number[] = [];
  for (let i = 1; i < lineCenters.length; i++) {
    const g = lineCenters[i] - lineCenters[i - 1];
    if (g >= Math.max(2.5, h * 0.0022) && g <= h * 0.032) {
      candidateGaps.push(g);
    }
  }
  if (candidateGaps.length === 0) return [];
  candidateGaps.sort((a, b) => a - b);
  const medianGap = candidateGaps[Math.floor(candidateGaps.length * 0.42)];

  // Cluster consecutive lines spaced roughly by medianGap into individual staves
  const clusters: number[][] = [];
  let current: number[] = [lineCenters[0]];
  for (let i = 1; i < lineCenters.length; i++) {
    const gap = lineCenters[i] - lineCenters[i - 1];
    if (gap <= medianGap * 1.65 && gap >= medianGap * 0.55) {
      current.push(lineCenters[i]);
    } else {
      if (current.length >= 4 && current.length <= 6) {
        clusters.push(current);
      } else if (current.length >= 9) {
        // Occasionally two tightly packed staves get merged; split into groups of 5
        for (let k = 0; k + 4 < current.length; k += 5) {
          clusters.push(current.slice(k, k + 5));
        }
      }
      current = [lineCenters[i]];
    }
  }
  if (current.length >= 4 && current.length <= 6) {
    clusters.push(current);
  } else if (current.length >= 9) {
    for (let k = 0; k + 4 < current.length; k += 5) {
      clusters.push(current.slice(k, k + 5));
    }
  }

  if (clusters.length === 0) return [];

  // Build padded bounding boxes, splitting tight gaps cleanly at midpoints
  const rawBoxes = clusters.map((lines) => {
    const topLine = lines[0];
    const bottomLine = lines[lines.length - 1];
    const staffH = Math.max(8, bottomLine - topLine);

    // Find precise left/right ink extent strictly inside [topLine, bottomLine]
    const y0 = Math.max(0, Math.floor(topLine - 1));
    const y1 = Math.min(h - 1, Math.ceil(bottomLine + 1));
    const bandH = Math.max(1, y1 - y0 + 1);
    let leftPx = Math.floor(w * 0.05);
    let rightPx = Math.floor(w * 0.95);

    const colDark = new Float32Array(w);
    for (let x = 0; x < w; x++) {
      let dark = 0;
      for (let y = y0; y <= y1; y++) {
        const idx = (y * w + x) * 4;
        const lum = data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
        if (lum < 190) dark++;
      }
      colDark[x] = dark / bandH;
    }

    // Staff lines themselves contribute ~5 dark pixels across the band
    const minStaffLineDensity = Math.min(0.45, Math.max(0.08, 3.2 / bandH));
    for (let x = Math.floor(w * 0.01); x < Math.floor(w * 0.4); x++) {
      if (colDark[x] >= minStaffLineDensity && x + 6 < w && colDark[x + 6] >= minStaffLineDensity) {
        leftPx = x;
        break;
      }
    }
    for (let x = Math.floor(w * 0.99); x > Math.floor(w * 0.6); x--) {
      if (colDark[x] >= minStaffLineDensity && x - 6 >= 0 && colDark[x - 6] >= minStaffLineDensity) {
        rightPx = x;
        break;
      }
    }

    // Generous vertical padding for stems, ledger lines, slurs, and dynamics
    const pad = staffH * 0.85;
    return {
      topLine,
      bottomLine,
      xLeft: Math.max(0, leftPx - 6),
      xRight: Math.min(w, rightPx + 6),
      yTop: Math.max(0, topLine - pad),
      yBottom: Math.min(h, bottomLine + pad),
    };
  });

  // Resolve any vertical overlap between consecutive staves at the exact midpoint
  for (let i = 1; i < rawBoxes.length; i++) {
    const prev = rawBoxes[i - 1];
    const curr = rawBoxes[i];
    if (prev.yBottom > curr.yTop) {
      const mid = (prev.bottomLine + curr.topLine) / 2;
      prev.yBottom = Math.max(prev.bottomLine + 4, mid - 1);
      curr.yTop = Math.min(curr.topLine - 4, mid + 1);
    }
  }

  return rawBoxes.map((b, idx) => {
    const box: StaffBox = {
      id: makeSafeId('st'),
      x: Number((b.xLeft / w).toFixed(4)),
      y: Number((b.yTop / h).toFixed(4)),
      width: Number(Math.max(0.05, (b.xRight - b.xLeft) / w).toFixed(4)),
      height: Number(Math.max(0.02, (b.yBottom - b.yTop) / h).toFixed(4)),
      order: idx,
      trimLeftRatio: idx > 0 ? 0.08 : 0,
      barlines: [],
    };
    box.barlines = detectBarlinesInStaff(canvas, box);
    return box;
  });
}

/**
 * Detects candidate vertical barline positions (normalized 0..1 within a staff box)
 * by finding tall, thin vertical ink strokes crossing the inner staff region.
 */
export function detectBarlinesInStaff(canvas: HTMLCanvasElement, box: StaffBox): number[] {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  const bx = Math.max(0, Math.floor(box.x * w));
  const by = Math.max(0, Math.floor(box.y * h));
  const bw = Math.max(10, Math.min(w - bx, Math.floor(box.width * w)));
  const bh = Math.max(10, Math.min(h - by, Math.floor(box.height * h)));

  // Scan the vertical middle band of the cropped staff box (where the 5 lines live)
  const img = ctx.getImageData(bx, by, bw, bh);
  const data = img.data;

  // Estimate inner 5-line top & bottom inside this crop using horizontal projection
  const rowDark = new Float32Array(bh);
  let maxRow = 0;
  for (let y = 0; y < bh; y++) {
    let d = 0;
    const ro = y * bw * 4;
    for (let x = Math.floor(bw * 0.1); x < Math.floor(bw * 0.9); x++) {
      const i = ro + x * 4;
      if (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 < 185) d++;
    }
    const f = d / Math.max(1, bw * 0.8);
    rowDark[y] = f;
    if (f > maxRow) maxRow = f;
  }

  let innerTop = Math.floor(bh * 0.28);
  let innerBottom = Math.floor(bh * 0.72);
  if (maxRow > 0.22) {
    const t = Math.max(0.24, maxRow * 0.45);
    const first = rowDark.findIndex((v) => v >= t);
    let last = -1;
    for (let y = bh - 1; y >= 0; y--) {
      if (rowDark[y] >= t) {
        last = y;
        break;
      }
    }
    if (first >= 0 && last - first >= 6) {
      innerTop = first;
      innerBottom = last;
    }
  }

  const innerH = Math.max(6, innerBottom - innerTop + 1);
  const colSpan = new Float32Array(bw);

  for (let x = 0; x < bw; x++) {
    let darkCount = 0;
    for (let y = innerTop; y <= innerBottom; y++) {
      const i = (y * bw + x) * 4;
      const lum = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      if (lum < 175) darkCount++;
    }
    colSpan[x] = darkCount / innerH;
  }

  // A barline spans nearly the entire height between top and bottom staff lines
  const rawBars: number[] = [];
  let inBar = false;
  let barStart = 0;
  for (let x = 0; x < bw; x++) {
    if (colSpan[x] >= 0.82 && !inBar) {
      inBar = true;
      barStart = x;
    } else if (colSpan[x] < 0.82 && inBar) {
      inBar = false;
      const thickness = x - barStart;
      // Thin vertical barline (ignore wide clefs/blocks)
      if (thickness >= 1 && thickness <= Math.max(6, bw * 0.008)) {
        const center = (barStart + x - 1) / 2;
        const norm = center / bw;
        // Skip the very far left edge & clef region
        if (norm > 0.07 && norm < 0.995) {
          rawBars.push(norm);
        }
      }
    }
  }

  // Merge double barlines or very close stems into single measure dividers
  const merged: number[] = [];
  for (const b of rawBars) {
    if (merged.length === 0 || b - merged[merged.length - 1] >= 0.055) {
      merged.push(Number(b.toFixed(4)));
    } else {
      // Keep the rightmost edge of a double barline/repeat pair
      merged[merged.length - 1] = Number(((merged[merged.length - 1] + b) / 2).toFixed(4));
    }
  }

  // If no barlines were found, place clean default 4-measure divisions as a starting guide
  if (merged.length === 0) {
    return [0.28, 0.52, 0.76, 0.98];
  }

  // Ensure a trailing barline near the right edge exists so the last measure has an explicit end
  if (merged[merged.length - 1] < 0.9) {
    merged.push(0.985);
  }
  return merged;
}

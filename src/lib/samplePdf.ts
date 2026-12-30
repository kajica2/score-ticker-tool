/**
 * Generates a real, standards-compliant 2-page engraved PDF score in memory
 * (Violin & Cello duet with crisp 5-line staves, barlines, clefs, noteheads,
 * and instrument labels) so users can test PDF slicing and ribbon playback
 * immediately without needing a PDF file on hand.
 */

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function drawStaffStream(opts: {
  x0: number;
  x1: number;
  yTop: number;
  lineGap: number;
  label: string;
  clefText: string;
  timeSigTop: string;
  timeSigBot: string;
  barCount: number;
  notePattern: number[];
  showClefLabel?: boolean;
}): string {
  const { x0, x1, yTop, lineGap, label, clefText, timeSigTop, timeSigBot, barCount, notePattern } = opts;
  const lines: string[] = [];
  const yBottom = yTop - 4 * lineGap;
  const w = x1 - x0;

  // Instrument label in left margin
  lines.push('BT /F1 9 Tf 0.15 0.15 0.18 rg');
  lines.push(`1 0 0 1 28 ${(yTop - 2.3 * lineGap).toFixed(1)} Tm (${escapePdfText(label)}) Tj`);
  lines.push('ET');

  // 5 horizontal staff lines
  lines.push('0.1 0.1 0.12 RG 0.7 w');
  for (let i = 0; i < 5; i++) {
    const y = yTop - i * lineGap;
    lines.push(`${x0.toFixed(1)} ${y.toFixed(1)} m ${x1.toFixed(1)} ${y.toFixed(1)} l S`);
  }

  // Left & right barlines
  lines.push('1.1 w');
  lines.push(`${x0.toFixed(1)} ${yTop.toFixed(1)} m ${x0.toFixed(1)} ${yBottom.toFixed(1)} l S`);
  lines.push(`${x1.toFixed(1)} ${yTop.toFixed(1)} m ${x1.toFixed(1)} ${yBottom.toFixed(1)} l S`);

  // Clef symbol approximation + time signature
  lines.push('BT /F2 18 Tf 0.08 0.08 0.1 rg');
  lines.push(`1 0 0 1 ${(x0 + 8).toFixed(1)} ${(yTop - 3.3 * lineGap).toFixed(1)} Tm (${escapePdfText(clefText)}) Tj`);
  lines.push('ET');

  if (opts.showClefLabel !== false) {
    lines.push('BT /F2 12 Tf 0.08 0.08 0.1 rg');
    lines.push(`1 0 0 1 ${(x0 + 28).toFixed(1)} ${(yTop - 1.7 * lineGap).toFixed(1)} Tm (${escapePdfText(timeSigTop)}) Tj`);
    lines.push(`1 0 0 1 ${(x0 + 28).toFixed(1)} ${(yTop - 3.7 * lineGap).toFixed(1)} Tm (${escapePdfText(timeSigBot)}) Tj`);
    lines.push('ET');
  }

  // Internal barlines & quarter notes
  const contentStart = x0 + 46;
  const barWidth = (x1 - contentStart) / barCount;

  lines.push('0.08 0.08 0.1 rg 0.1 0.1 0.12 RG');
  for (let b = 0; b < barCount; b++) {
    const bx = contentStart + b * barWidth;
    if (b > 0) {
      lines.push('0.9 w');
      lines.push(`${bx.toFixed(1)} ${yTop.toFixed(1)} m ${bx.toFixed(1)} ${yBottom.toFixed(1)} l S`);
    }

    // Draw 4 quarter notes per measure using cubic circles
    const noteGap = (barWidth - 18) / 4;
    for (let n = 0; n < 4; n++) {
      const step = notePattern[(b * 4 + n) % notePattern.length];
      const nx = bx + 14 + n * noteGap;
      const ny = yBottom + step * (lineGap / 2);
      const rx = 3.8;
      const ry = 2.6;
      const kx = rx * 0.55;
      const ky = ry * 0.55;
      lines.push(
        `${(nx - rx).toFixed(1)} ${ny.toFixed(1)} m ` +
          `${(nx - rx).toFixed(1)} ${(ny + ky).toFixed(1)} ${(nx - kx).toFixed(1)} ${(ny + ry).toFixed(1)} ${nx.toFixed(1)} ${(ny + ry).toFixed(1)} c ` +
          `${(nx + kx).toFixed(1)} ${(ny + ry).toFixed(1)} ${(nx + rx).toFixed(1)} ${(ny + ky).toFixed(1)} ${(nx + rx).toFixed(1)} ${ny.toFixed(1)} c ` +
          `${(nx + rx).toFixed(1)} ${(ny - ky).toFixed(1)} ${(nx + kx).toFixed(1)} ${(ny - ry).toFixed(1)} ${nx.toFixed(1)} ${(ny - ry).toFixed(1)} c ` +
          `${(nx - kx).toFixed(1)} ${(ny - ry).toFixed(1)} ${(nx - rx).toFixed(1)} ${(ny - ky).toFixed(1)} ${(nx - rx).toFixed(1)} ${ny.toFixed(1)} c f`
      );
      // Stem (down if above middle line, up otherwise)
      lines.push('0.85 w');
      if (step >= 4) {
        lines.push(`${(nx - rx + 0.4).toFixed(1)} ${ny.toFixed(1)} m ${(nx - rx + 0.4).toFixed(1)} ${(ny - 20).toFixed(1)} l S`);
      } else {
        lines.push(`${(nx + rx - 0.4).toFixed(1)} ${ny.toFixed(1)} m ${(nx + rx - 0.4).toFixed(1)} ${(ny + 20).toFixed(1)} l S`);
      }
    }

    // Measure number above first staff bar
    if (b === 0 && w > 100) {
      // quiet marker
    }
  }

  return lines.join('\n');
}

function buildPageStream(pageNum: number): string {
  const parts: string[] = [];

  if (pageNum === 1) {
    parts.push('BT /F2 20 Tf 0.08 0.08 0.12 rg 1 0 0 1 205 742 Tm (Morning Duet in G) Tj ET');
    parts.push('BT /F1 10 Tf 0.35 0.35 0.4 rg 1 0 0 1 232 724 Tm (Sample Chamber Exercise) Tj ET');
    parts.push('BT /F1 9 Tf 0.2 0.2 0.24 rg 1 0 0 1 82 702 Tm (Moderato  q = 96) Tj ET');
  } else {
    parts.push(`BT /F1 9 Tf 0.35 0.35 0.4 rg 1 0 0 1 540 755 Tm (${pageNum}) Tj ET`);
  }

  const systemTops = pageNum === 1 ? [660, 470, 280] : [690, 500, 310];
  const violinNotes = [2, 4, 5, 6, 7, 6, 4, 5, 3, 5, 6, 7, 8, 6, 5, 4];
  const celloNotes = [0, 0, 2, 2, 3, 3, 1, 2, 0, 2, 4, 2, 3, 1, 0, 0];

  systemTops.forEach((sysTop, sIdx) => {
    const showTime = pageNum === 1 && sIdx === 0;
    // System bracket connecting Violin & Cello
    parts.push('0.12 0.12 0.14 RG 1.4 w');
    parts.push(`78 ${(sysTop + 2).toFixed(1)} m 78 ${(sysTop - 94).toFixed(1)} l S`);

    // Violin I staff
    parts.push(
      drawStaffStream({
        x0: 82,
        x1: 562,
        yTop: sysTop,
        lineGap: 6.5,
        label: sIdx === 0 && pageNum === 1 ? 'Violin I' : 'Vln. I',
        clefText: 'G',
        timeSigTop: '4',
        timeSigBot: '4',
        barCount: 4,
        notePattern: violinNotes.map((n) => (n + sIdx) % 9),
        showClefLabel: showTime,
      })
    );

    // Cello staff
    parts.push(
      drawStaffStream({
        x0: 82,
        x1: 562,
        yTop: sysTop - 66,
        lineGap: 6.5,
        label: sIdx === 0 && pageNum === 1 ? 'Cello' : 'Vc.',
        clefText: 'F',
        timeSigTop: '4',
        timeSigBot: '4',
        barCount: 4,
        notePattern: celloNotes.map((n) => (n + sIdx) % 6),
        showClefLabel: showTime,
      })
    );
  });

  return parts.join('\n');
}

export function generateSampleScorePdfBytes(): ArrayBuffer {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  // 1: Catalog, 2: Pages placeholder
  const catalogId = addObj('');
  const pagesId = addObj('');
  const font1Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const font2Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds: number[] = [];
  for (let p = 1; p <= 2; p++) {
    const stream = buildPageStream(p);
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  objects.forEach((body, idx) => {
    offsets.push(pdf.length);
    pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  const encoder = new TextEncoder();
  return encoder.encode(pdf).buffer;
}

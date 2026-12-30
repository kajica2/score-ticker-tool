import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs';
import { GoogleGenAI } from '@google/genai';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface AnalyzedStaff {
  label: string;
  clef?: string;
  xLeft: number;
  yTop: number;
  xRight: number;
  yBottom: number;
}

interface AnalyzeScoreResult {
  staves: AnalyzedStaff[];
  timeSignatureNumerator?: number;
  timeSignatureDenominator?: number;
  suggestedTitle?: string;
  suggestedComposer?: string;
}

const ANALYZE_SCHEMA = {
  type: 'object',
  properties: {
    suggestedTitle: {
      type: 'string',
      description: 'Title printed on the page if visible (e.g. top of page 1), otherwise empty string.',
    },
    suggestedComposer: {
      type: 'string',
      description: 'Composer name printed on the page if visible, otherwise empty string.',
    },
    timeSignatureNumerator: {
      type: 'integer',
      description: 'Top number of the primary time signature if visible (e.g. 4 for 4/4), or 0 if not visible.',
    },
    timeSignatureDenominator: {
      type: 'integer',
      description: 'Bottom number of the primary time signature if visible (e.g. 4 for 4/4), or 0 if not visible.',
    },
    staves: {
      type: 'array',
      description: 'Every individual 5-line musical staff on the page, ordered top to bottom. Split grand staves (piano/organ) into separate right-hand and left-hand staves.',
      items: {
        type: 'object',
        properties: {
          label: {
            type: 'string',
            description: 'Instrument or vocal part name for this single staff (e.g. "Violin I", "Flute", "Soprano", "Piano RH", "Piano LH", "Melody"). If unlabelled, infer from clef/context or use "Part 1", "Part 2", etc. consistently across systems.',
          },
          clef: {
            type: 'string',
            description: 'Clef name if readable (e.g. "Treble", "Bass", "Alto", "Tenor", "Percussion").',
          },
          xLeft: {
            type: 'number',
            description: 'Normalized left edge of the staff (0.0 to 1.0 of page width), starting at the clef/left barline (exclude far-left margin instrument name text).',
          },
          yTop: {
            type: 'number',
            description: 'Normalized top edge (0.0 to 1.0 of page height), including generous padding above the top staff line for ledger lines, dynamics, and stems.',
          },
          xRight: {
            type: 'number',
            description: 'Normalized right edge of the staff (0.0 to 1.0 of page width), including the rightmost barline.',
          },
          yBottom: {
            type: 'number',
            description: 'Normalized bottom edge (0.0 to 1.0 of page height), including generous padding below the bottom staff line for ledger lines, lyrics, and dynamics.',
          },
        },
        required: ['label', 'xLeft', 'yTop', 'xRight', 'yBottom'],
      },
    },
  },
  required: ['staves'],
} as const;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '14mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  app.post('/api/analyze-score', async (req: Request, res: Response) => {
    try {
      const { imageDataUrl, existingHints } = req.body as {
        imageDataUrl?: string;
        existingHints?: string;
      };

      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error: 'Gemini API key is not configured. Please check your Secrets panel.',
        });
        return;
      }

      if (!imageDataUrl || typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith('data:image/')) {
        res.status(400).json({ error: 'A valid imageDataUrl (data:image/...) is required.' });
        return;
      }

      const match = imageDataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
      if (!match) {
        res.status(400).json({ error: 'Image must be base64-encoded PNG, JPEG, or WebP.' });
        return;
      }
      const mimeType = match[1];
      const base64Data = match[2];

      // Guard against oversized payloads (~10MB raw base64)
      if (base64Data.length > 10 * 1024 * 1024) {
        res.status(413).json({ error: 'Page snapshot is too large. Please try a lower resolution.' });
        return;
      }

      const prompt = [
        'Analyze this sheet music score page and identify every individual 5-line musical staff from top to bottom.',
        'Important rules:',
        '1. Separate EVERY single staff individually—even when joined by a brace or bracket (e.g., Piano becomes "Piano RH" and "Piano LH"; Choir SATB becomes "Soprano", "Alto", "Tenor", "Bass").',
        '2. Use consistent part labels across repeated systems on the page (if system 1 has Flute and Clarinet, system 2 should use the exact same names "Flute" and "Clarinet").',
        '3. Normalized coordinates (0.0 to 1.0): xLeft starts at the left barline/clef (do not include distant margin label text), xRight ends at the right barline, yTop/yBottom include comfortable padding for notes above/below the staff lines and dynamics.',
        '4. Read the page title, composer, and primary time signature if visible.',
        existingHints ? `Known instrument names already in this score (reuse exact names when matching): ${existingHints}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are a precise optical music layout analyzer. Return strictly valid JSON matching the requested schema. Do not include commentary.',
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: base64Data,
          },
          {
            type: 'text',
            text: prompt,
          },
        ],
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: ANALYZE_SCHEMA,
        },
        store: false,
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty response from vision analyzer.' });
        return;
      }

      const parsed = JSON.parse(rawText) as AnalyzeScoreResult;
      const staves = Array.isArray(parsed.staves)
        ? parsed.staves
            .map((s) => {
              const xLeft = clamp(Number(s.xLeft), 0, 0.95);
              const xRight = clamp(Number(s.xRight), xLeft + 0.05, 1);
              const yTop = clamp(Number(s.yTop), 0, 0.97);
              const yBottom = clamp(Number(s.yBottom), yTop + 0.025, 1);
              return {
                label: String(s.label || 'Part 1').trim().slice(0, 64) || 'Part 1',
                clef: s.clef ? String(s.clef).trim().slice(0, 24) : undefined,
                xLeft,
                yTop,
                xRight,
                yBottom,
              };
            })
            .slice(0, 40)
        : [];

      res.json({
        staves,
        suggestedTitle: parsed.suggestedTitle ? String(parsed.suggestedTitle).trim().slice(0, 140) : undefined,
        suggestedComposer: parsed.suggestedComposer ? String(parsed.suggestedComposer).trim().slice(0, 100) : undefined,
        timeSignatureNumerator:
          typeof parsed.timeSignatureNumerator === 'number' && parsed.timeSignatureNumerator >= 1 && parsed.timeSignatureNumerator <= 32
            ? parsed.timeSignatureNumerator
            : undefined,
        timeSignatureDenominator:
          typeof parsed.timeSignatureDenominator === 'number' &&
          [1, 2, 4, 8, 16].includes(parsed.timeSignatureDenominator)
            ? parsed.timeSignatureDenominator
            : undefined,
      });
    } catch (error) {
      console.error('Error analyzing score page:', error);
      const message = error instanceof Error ? error.message : 'Failed to analyze score page.';
      res.status(500).json({ error: message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StaveRoll server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

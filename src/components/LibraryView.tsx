import { useState, useRef, type DragEvent } from 'react';
import type { User } from 'firebase/auth';
import { FileMusic, Play, Scissors, Trash2, Upload, Sparkles, Cloud } from 'lucide-react';
import type { ScoreDoc } from '../types';

interface LibraryViewProps {
  user: User | null;
  authReady: boolean;
  scores: ScoreDoc[];
  loading: boolean;
  busyUploading: boolean;
  error: string | null;
  onSignIn: () => void;
  onUploadFile: (file: File) => void;
  onLoadSamplePdf: () => void;
  onOpenScore: (score: ScoreDoc, target: 'editor' | 'player') => void;
  onDeleteScore: (score: ScoreDoc) => void;
}

export function LibraryView({
  user,
  authReady,
  scores,
  loading,
  busyUploading,
  error,
  onSignIn,
  onUploadFile,
  onLoadSamplePdf,
  onOpenScore,
  onDeleteScore,
}: LibraryViewProps) {
  const [dragging, setDragging] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))) {
      onUploadFile(file);
    }
  };

  return (
    <main className="max-w-6xl mx-auto px-5 md:px-8 py-8 md:py-10">
      {/* Intro Heading + Upload Drop Zone */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch mb-10">
        <div className="lg:col-span-6 flex flex-col justify-center">
          <p className="text-xs font-medium text-blue-700 mb-2">PDF Score Practice Studio</p>
          <h1 className="text-3xl md:text-4xl font-semibold tracking-tight text-slate-900 leading-tight mb-3 text-balance">
            Slice multi-part scores into individual scrolling ribbons.
          </h1>
          <p className="text-base text-slate-600 leading-relaxed max-w-xl mb-6">
            Upload any PDF score to separate individual staves by instrument without altering the
            source file. Play along with a beat-synced horizontal cursor, metronome click, and
            count-in—with all crop edits saved to your cloud library.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            {!user && authReady && (
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors cursor-pointer"
              >
                <Cloud className="w-4 h-4" />
                Sign in to Save Library
              </button>
            )}
            <button
              type="button"
              disabled={busyUploading}
              onClick={onLoadSamplePdf}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-60"
            >
              <Sparkles className="w-4 h-4 text-blue-700" />
              Try Sample Duet PDF
            </button>
          </div>
        </div>

        <div className="lg:col-span-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`h-full min-h-[210px] rounded-xl border-2 border-dashed flex flex-col items-center justify-center p-8 text-center transition-colors cursor-pointer ${
              dragging
                ? 'border-blue-600 bg-blue-50/70'
                : 'border-slate-300 bg-white hover:border-blue-500 hover:bg-slate-50/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadFile(file);
                e.target.value = '';
              }}
            />
            <div className="w-11 h-11 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center mb-4">
              <Upload className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-slate-900 mb-1">
              {busyUploading ? 'Reading PDF and detecting staves...' : 'Drop a sheet music PDF here'}
            </p>
            <p className="text-xs text-slate-500 max-w-xs">
              Original file stays untouched in your browser.{' '}
              {user
                ? 'Crops and instrument parts sync to your account.'
                : 'Sign in with Google to save scores to the cloud.'}
            </p>
          </div>
        </div>
      </section>

      {error && (
        <div className="mb-6 px-4 py-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-sm">
          {error}
        </div>
      )}

      {/* Cloud Library Table / List */}
      <section>
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="text-lg font-semibold text-slate-900">Your Score Library</h2>
          {user && !loading && (
            <span className="text-xs text-slate-500 tabular-nums">
              {scores.length} {scores.length === 1 ? 'score' : 'scores'}
            </span>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {!authReady || loading ? (
            <div className="divide-y divide-slate-100">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="px-5 py-4 flex items-center justify-between gap-4 animate-pulse">
                  <div className="space-y-2 flex-1">
                    <div className="h-4 w-56 bg-slate-200 rounded" />
                    <div className="h-3 w-40 bg-slate-100 rounded" />
                  </div>
                  <div className="h-8 w-28 bg-slate-100 rounded-lg" />
                </div>
              ))}
            </div>
          ) : !user ? (
            <div className="px-6 py-12 text-center">
              <FileMusic className="w-8 h-8 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-900 mb-1">
                Sign in to sync your score library across sessions
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto mb-4">
                Your uploaded PDF stays cached locally on your device, while all staff crop boxes,
                instrument labels, barlines, and tempo settings are stored securely in Cloud
                Firestore.
              </p>
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Sign in with Google
              </button>
            </div>
          ) : scores.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <FileMusic className="w-8 h-8 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-900 mb-1">No scores saved yet</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto mb-4">
                Upload a PDF above or load the built-in Violin &amp; Cello sample duet to see
                automatic staff separation and the scrolling practice ribbon in action.
              </p>
              <button
                type="button"
                onClick={onLoadSamplePdf}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Try Sample Duet PDF
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {scores.map((score) => (
                <div
                  key={score.id}
                  className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenScore(score, 'player')}
                      className="text-left text-sm font-semibold text-slate-900 hover:text-blue-700 transition-colors truncate block max-w-full cursor-pointer"
                    >
                      {score.title}
                    </button>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      {score.composer && (
                        <>
                          <span>{score.composer}</span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                      <span className="tabular-nums">
                        {score.pageCount} {score.pageCount === 1 ? 'page' : 'pages'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {score.totalStavesDetected ?? 0}{' '}
                        {(score.totalStavesDetected ?? 0) === 1 ? 'staff' : 'staves'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {score.timeSignatureNumerator}/{score.timeSignatureDenominator}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{score.defaultBpm} BPM</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenScore(score, 'editor')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      Edit Crops
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenScore(score, 'player')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Play Ribbon
                    </button>

                    {confirmDeleteId === score.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteScore(score);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2.5 py-1.5 text-xs font-medium text-white bg-rose-600 rounded-lg hover:bg-rose-700 cursor-pointer"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(score.id)}
                        aria-label={`Delete ${score.title}`}
                        className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

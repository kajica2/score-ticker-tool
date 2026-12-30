import { useState, useRef } from 'react';
import { FileUp, ArrowLeft } from 'lucide-react';
import type { ScoreDoc } from '../types';

interface MissingPdfPromptProps {
  score: ScoreDoc;
  onAttachFile: (file: File) => void;
  onBack: () => void;
}

export function MissingPdfPrompt({ score, onAttachFile, onBack }: MissingPdfPromptProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div className="max-w-xl mx-auto px-6 py-16 text-center">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) onAttachFile(f);
        }}
        className={`bg-white border-2 border-dashed rounded-xl p-10 transition-colors ${
          dragging ? 'border-blue-600 bg-blue-50/50' : 'border-slate-300'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onAttachFile(f);
            e.target.value = '';
          }}
        />
        <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center mx-auto mb-4">
          <FileUp className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-semibold text-slate-900 mb-2">
          Re-attach local PDF for “{score.title}”
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed mb-6">
          All of your staff crop boxes, instrument labels, barlines, and tempo settings are safely
          loaded from the cloud. Select the original PDF file (
          <span className="font-mono text-xs text-slate-800">{score.fileName}</span>) on this device
          to display your cropped music ribbon.
        </p>
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Library
          </button>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 cursor-pointer"
          >
            <FileUp className="w-4 h-4" />
            Select PDF File
          </button>
        </div>
      </div>
    </div>
  );
}

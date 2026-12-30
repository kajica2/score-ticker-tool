import type { User } from 'firebase/auth';
import { LogOut, Upload } from 'lucide-react';
import type { AppView } from '../types';

interface TopHeaderProps {
  activeView: AppView;
  hasActiveScore: boolean;
  user: User | null;
  onNavigate: (view: AppView) => void;
  onUploadClick: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
}

export function TopHeader({
  activeView,
  hasActiveScore,
  user,
  onNavigate,
  onUploadClick,
  onSignIn,
  onSignOut,
}: TopHeaderProps) {
  return (
    <header className="h-14 bg-white border-b border-slate-200 px-5 md:px-7 flex items-center justify-between gap-8 shrink-0">
      {/* Zone 1: Single wordmark */}
      <button
        type="button"
        onClick={() => onNavigate('library')}
        className="font-display text-lg font-bold tracking-tight text-slate-900 hover:text-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        StaveRoll
      </button>

      {/* Zone 2: Clean single-line text navigation */}
      <nav className="flex items-center gap-6 text-sm font-medium">
        <button
          type="button"
          onClick={() => onNavigate('library')}
          className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeView === 'library'
              ? 'border-blue-700 text-slate-900'
              : 'border-transparent text-slate-500 hover:text-slate-900'
          }`}
        >
          Library
        </button>
        <button
          type="button"
          disabled={!hasActiveScore}
          onClick={() => onNavigate('editor')}
          className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            !hasActiveScore
              ? 'border-transparent text-slate-300 cursor-not-allowed'
              : activeView === 'editor'
              ? 'border-blue-700 text-slate-900 cursor-pointer'
              : 'border-transparent text-slate-500 hover:text-slate-900 cursor-pointer'
          }`}
        >
          Crop Editor
        </button>
        <button
          type="button"
          disabled={!hasActiveScore}
          onClick={() => onNavigate('player')}
          className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            !hasActiveScore
              ? 'border-transparent text-slate-300 cursor-not-allowed'
              : activeView === 'player'
              ? 'border-blue-700 text-slate-900 cursor-pointer'
              : 'border-transparent text-slate-500 hover:text-slate-900 cursor-pointer'
          }`}
        >
          Ribbon Player
        </button>
      </nav>

      {/* Zone 3: Primary action + compact account trigger */}
      <div className="flex items-center gap-3 shrink-0">
        {user ? (
          <>
            <button
              type="button"
              onClick={onUploadClick}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload PDF
            </button>
            <button
              type="button"
              onClick={onSignOut}
              title={`Sign out (${user.email || user.displayName || 'account'})`}
              className="inline-flex items-center gap-1.5 p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onSignIn}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Sign in with Google
          </button>
        )}
      </div>
    </header>
  );
}

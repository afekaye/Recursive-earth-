import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  AlertTriangle,
  Copy,
  Maximize2,
  Minimize2,
  Minus,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DesktopAppDefinition } from '../../lib/desktopRegistry';
import { DesktopAppIcon } from './DesktopAppIcon';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopWindowState {
  instanceId: string;
  appId: string;
  title: string;
  bounds: WindowBounds;
  prevBounds: WindowBounds | null;
  isMinimized: boolean;
  isMaximized: boolean;
  zIndex: number;
  isDirty: boolean;
  history: string[];
  params?: Record<string, string>;
}

interface WindowFrameProps {
  win: DesktopWindowState;
  app: DesktopAppDefinition;
  isActive: boolean;
  isCompactViewport: boolean;
  workspaceRect: { width: number; height: number };
  onFocus: (instanceId: string) => void;
  onMinimize: (instanceId: string) => void;
  onToggleMaximize: (instanceId: string) => void;
  onRequestClose: (instanceId: string, force?: boolean) => void;
  onBack: (instanceId: string) => void;
  onUpdateBounds: (instanceId: string, bounds: WindowBounds) => void;
  onNewInstance?: (appId: string) => void;
  children: React.ReactNode;
}

export const DesktopWindowFrame: React.FC<WindowFrameProps> = ({
  win,
  app,
  isActive,
  isCompactViewport,
  workspaceRect,
  onFocus,
  onMinimize,
  onToggleMaximize,
  onRequestClose,
  onBack,
  onUpdateBounds,
  onNewInstance,
  children,
}) => {
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const dragStateRef = useRef<{
    mode: 'drag' | 'resize';
    startX: number;
    startY: number;
    origBounds: WindowBounds;
  } | null>(null);

  useEffect(() => {
    if (!win.isDirty) {
      setConfirmDiscardOpen(false);
    }
  }, [win.isDirty]);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const state = dragStateRef.current;
      if (!state) return;
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      const maxW = Math.max(360, workspaceRect.width);
      const maxH = Math.max(320, workspaceRect.height);

      if (state.mode === 'drag') {
        const nextX = Math.max(0, Math.min(maxW - 140, state.origBounds.x + dx));
        const nextY = Math.max(0, Math.min(maxH - 48, state.origBounds.y + dy));
        onUpdateBounds(win.instanceId, {
          ...state.origBounds,
          x: nextX,
          y: nextY,
        });
      } else {
        const nextW = Math.max(380, Math.min(maxW - state.origBounds.x, state.origBounds.width + dx));
        const nextH = Math.max(280, Math.min(maxH - state.origBounds.y, state.origBounds.height + dy));
        onUpdateBounds(win.instanceId, {
          ...state.origBounds,
          width: nextW,
          height: nextH,
        });
      }
    };

    const handlePointerUp = () => {
      dragStateRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [win.instanceId, workspaceRect.width, workspaceRect.height, onUpdateBounds]);

  if (win.isMinimized) {
    return null;
  }

  const effectiveMaximized = isCompactViewport || win.isMaximized;

  const handleTriggerClose = () => {
    if (win.isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onRequestClose(win.instanceId);
  };

  const handleTitlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    onFocus(win.instanceId);
    if (effectiveMaximized) return;
    if ((e.target as HTMLElement).closest('button')) return;
    dragStateRef.current = {
      mode: 'drag',
      startX: e.clientX,
      startY: e.clientY,
      origBounds: win.bounds,
    };
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onFocus(win.instanceId);
    if (effectiveMaximized) return;
    dragStateRef.current = {
      mode: 'resize',
      startX: e.clientX,
      startY: e.clientY,
      origBounds: win.bounds,
    };
  };

  const frameStyle: React.CSSProperties = effectiveMaximized
    ? {
        left: 0,
        top: 0,
        width: '100%',
        height: '100%',
        zIndex: win.zIndex,
      }
    : {
        left: `${Math.max(0, Math.min(Math.max(0, workspaceRect.width - 280), win.bounds.x))}px`,
        top: `${Math.max(0, Math.min(Math.max(0, workspaceRect.height - 120), win.bounds.y))}px`,
        width: `${Math.min(win.bounds.width, Math.max(360, workspaceRect.width - 16))}px`,
        height: `${Math.min(win.bounds.height, Math.max(300, workspaceRect.height - 16))}px`,
        zIndex: win.zIndex,
      };

  return (
    <section
      role="dialog"
      aria-label={win.title}
      tabIndex={-1}
      onPointerDown={() => onFocus(win.instanceId)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          if (confirmDiscardOpen) {
            e.stopPropagation();
            setConfirmDiscardOpen(false);
          }
        }
      }}
      style={frameStyle}
      className={`absolute flex flex-col bg-[#0A0E18]/95 backdrop-blur-xl overflow-hidden transition-shadow ${
        effectiveMaximized ? 'rounded-none md:rounded-xl' : 'rounded-xl'
      } ${
        isActive
          ? 'border border-cyan-500/50 shadow-[0_24px_60px_rgba(0,0,0,0.68)]'
          : 'border border-slate-800/90 shadow-[0_14px_34px_rgba(0,0,0,0.48)] opacity-95'
      }`}
    >
      {/* Window Titlebar */}
      <div
        onPointerDown={handleTitlePointerDown}
        onDoubleClick={() => {
          if (!isCompactViewport) onToggleMaximize(win.instanceId);
        }}
        className={`h-11 shrink-0 px-3 flex items-center justify-between gap-2 border-b select-none touch-none ${
          isActive
            ? 'bg-slate-900/95 border-slate-700/80'
            : 'bg-slate-950/90 border-slate-800/80'
        } ${!effectiveMaximized ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        {/* Left Navigation + Identity */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => onBack(win.instanceId)}
            title="Back (previous workspace or desktop)"
            aria-label={`Back from ${win.title}`}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div
            className={`w-6 h-6 rounded-md border flex items-center justify-center shrink-0 ${app.accentBg} ${app.accentText} ${app.accentBorder}`}
          >
            <DesktopAppIcon icon={app.icon} className="w-3.5 h-3.5" />
          </div>

          <div className="min-w-0 flex items-center gap-2">
            <h2 className="text-xs font-semibold text-slate-100 truncate">{win.title}</h2>
            {win.isDirty && (
              <span
                className="text-[10px] font-mono text-amber-300 shrink-0"
                title="Unsaved edits active"
              >
                · Unsaved
              </span>
            )}
            {app.category === 'cloned' && (
              <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-mono text-emerald-300 shrink-0">
                <ShieldCheck className="w-3 h-3" />
                <span>Contained</span>
              </span>
            )}
          </div>
        </div>

        {/* Right Window Controls */}
        <div className="flex items-center gap-1 shrink-0">
          {app.multiInstance && onNewInstance && !isCompactViewport && (
            <button
              type="button"
              onClick={() => onNewInstance(app.id)}
              title="Open another window"
              aria-label={`Open new window for ${app.shortTitle}`}
              className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-slate-800 transition-colors"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onMinimize(win.instanceId)}
            disabled={win.isDirty}
            title={win.isDirty ? 'Wait for this draft to save before minimising' : 'Minimise to Dock'}
            aria-label={`Minimise ${win.title}`}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          {!isCompactViewport && (
            <button
              type="button"
              onClick={() => onToggleMaximize(win.instanceId)}
              title={win.isMaximized ? 'Restore previous size' : 'Maximise window'}
              aria-label={win.isMaximized ? `Restore ${win.title}` : `Maximise ${win.title}`}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
            >
              {win.isMaximized ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleTriggerClose}
            title="Close window"
            aria-label={`Close ${win.title}`}
            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-950/60 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Unsaved Work Protection Overlay */}
      {confirmDiscardOpen && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={`unsaved-title-${win.instanceId}`}
          className="bg-amber-950/90 border-b border-amber-700/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0"
        >
          <div className="flex items-center gap-2 text-amber-100">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span id={`unsaved-title-${win.instanceId}`}>
              The latest draft is still saving or could not be saved for <strong>{win.title}</strong>. Closing now may lose recent edits.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmDiscardOpen(false)}
              className="px-3 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 font-medium"
            >
              Keep Editing
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmDiscardOpen(false);
                onRequestClose(win.instanceId, true);
              }}
              className="px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-semibold"
            >
              Close Anyway
            </button>
          </div>
        </div>
      )}

      {/* Window Content Viewport */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
        {children}
      </div>

      {/* Bottom-Right Resize Grip (Desktop/Tablet) */}
      {!effectiveMaximized && (
        <button
          type="button"
          onPointerDown={handleResizePointerDown}
          aria-label={`Resize ${win.title}`}
          title="Drag to resize window"
          className="absolute bottom-0 right-0 w-5 h-5 cursor-nwse-resize flex items-end justify-end p-1 text-slate-600 hover:text-cyan-400 touch-none"
        >
          <span className="w-2.5 h-2.5 border-r-2 border-b-2 border-current rounded-br-[2px]" />
        </button>
      )}
    </section>
  );
};

'use client';

import { useState, type ReactNode } from 'react';
import { cn, copyToClipboard } from '@/lib/utils';
import { Check, Copy, Code2 } from 'lucide-react';

/** Syntax-highlight a formatted JSON string using the Reflex dark palette. */
export function renderHighlightedJson(jsonStr: string): ReactNode {
  const bracketColors = ['text-amber-400', 'text-cyan-400', 'text-purple-400', 'text-emerald-400'];
  let depth = 0;

  return jsonStr.split('\n').map((line, lIdx) => {
    const tokens = line.split(/("(?:\\.|[^"\\])*"|[{}[\]:,])/g);
    const colonIdx = line.indexOf(':');

    return (
      <div key={lIdx} className="leading-relaxed">
        {tokens.map((token, tIdx) => {
          if (!token) return null;

          if (token === '{' || token === '[') {
            const color = bracketColors[depth % bracketColors.length];
            depth++;
            return (
              <span key={tIdx} className={cn('font-bold', color)}>
                {token}
              </span>
            );
          }

          if (token === '}' || token === ']') {
            depth = Math.max(0, depth - 1);
            const color = bracketColors[depth % bracketColors.length];
            return (
              <span key={tIdx} className={cn('font-bold', color)}>
                {token}
              </span>
            );
          }

          if (token.startsWith('"') && token.endsWith('"')) {
            const isKey = colonIdx !== -1 && line.indexOf(token) < colonIdx;
            return (
              <span key={tIdx} className={isKey ? 'text-sky-300 font-semibold' : 'text-emerald-300'}>
                {token}
              </span>
            );
          }

          if (token === ':' || token === ',') {
            return (
              <span key={tIdx} className="text-slate-500 font-bold">
                {token}
              </span>
            );
          }

          const trimmed = token.trim();
          if (trimmed === 'true' || trimmed === 'false') {
            return (
              <span key={tIdx} className="text-amber-300">
                {token}
              </span>
            );
          }
          if (trimmed === 'null') {
            return (
              <span key={tIdx} className="text-slate-500 italic">
                {token}
              </span>
            );
          }
          if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)) {
            return (
              <span key={tIdx} className="text-purple-300">
                {token}
              </span>
            );
          }

          return (
            <span key={tIdx} className="text-slate-300">
              {token}
            </span>
          );
        })}
      </div>
    );
  });
}

function tryParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

interface UnwrappedContentItem {
  type: string;
  parsed?: unknown;
  text?: string;
  rawItem: unknown;
}

interface UnwrappedMcpResult {
  isMcpEnvelope: boolean;
  isError: boolean;
  meta: Record<string, unknown> | null;
  items: UnwrappedContentItem[];
  rawObj: unknown;
}

function unwrapMcpResponse(raw: unknown): UnwrappedMcpResult {
  const parsed = tryParseJson(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      isMcpEnvelope: false,
      isError: false,
      meta: null,
      items: [],
      rawObj: parsed,
    };
  }

  const obj = parsed as Record<string, unknown>;
  const content = obj.content;
  const hasMcpShape = Array.isArray(content) && ('isError' in obj || '_meta' in obj || content.every((c) => c && typeof c === 'object' && 'type' in (c as Record<string, unknown>)));

  if (!hasMcpShape) {
    return {
      isMcpEnvelope: false,
      isError: Boolean(obj.isError),
      meta: null,
      items: [],
      rawObj: parsed,
    };
  }

  const meta = obj._meta && typeof obj._meta === 'object' && !Array.isArray(obj._meta)
    ? (obj._meta as Record<string, unknown>)
    : null;

  const items: UnwrappedContentItem[] = (content as unknown[]).map((entry) => {
    if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const type = typeof rec.type === 'string' ? rec.type : 'unknown';
      if (type === 'text' && typeof rec.text === 'string') {
        const inner = tryParseJson(rec.text);
        if (typeof inner !== 'string') {
          return { type, parsed: inner, rawItem: entry };
        }
        return { type, text: rec.text, rawItem: entry };
      }
      return { type, parsed: rec, rawItem: entry };
    }
    return { type: 'unknown', parsed: entry, rawItem: entry };
  });

  return {
    isMcpEnvelope: true,
    isError: Boolean(obj.isError),
    meta,
    items,
    rawObj: parsed,
  };
}

function formatCopyText(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

/** Compact JSON payload box with syntax highlighting and one-click copy. */
export function JsonPayloadBox({
  data,
  emptyText = '—',
  className,
}: {
  data: unknown;
  emptyText?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const parsed = tryParseJson(data);
  const isEmpty =
    parsed === null ||
    parsed === undefined ||
    parsed === '' ||
    (typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed as object).length === 0);

  const formatted = isEmpty ? '' : formatCopyText(parsed);

  const handleCopy = async () => {
    if (!formatted) return;
    if (await copyToClipboard(formatted)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className={cn(
        'relative overflow-auto rounded-lg border border-white/[0.08] bg-bg-deep/80 p-2.5 font-mono text-[11px]',
        className
      )}
    >
      {isEmpty ? (
        <span className="text-ink-secondary">{emptyText}</span>
      ) : (
        <>
          <button
            type="button"
            onClick={handleCopy}
            title="Copy payload"
            className="float-right ml-2 mb-1 inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-ink-secondary hover:bg-white/[0.12] hover:text-ink-primary transition-colors cursor-pointer"
          >
            {copied ? <Check className="h-2.5 w-2.5 text-signal-healthy" /> : <Copy className="h-2.5 w-2.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          {typeof parsed === 'string' ? (
            <pre className="whitespace-pre-wrap break-words text-emerald-300 leading-relaxed">{parsed}</pre>
          ) : (
            <div className="whitespace-pre-wrap break-words">{renderHighlightedJson(formatted)}</div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Renders tool execution response payloads cleanly: unwraps MCP envelopes
 * (`content[].text` JSON strings + `_meta` + `isError`) into readable,
 * syntax-highlighted JSON with HTTP/request chips and a Parsed/Raw toggle.
 */
export function ResponsePayloadViewer({
  data,
  emptyText = '—',
  className,
}: {
  data: unknown;
  emptyText?: string;
  className?: string;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);

  if (data === null || data === undefined || data === '') {
    return (
      <div
        className={cn(
          'overflow-auto rounded-lg border border-white/[0.08] bg-bg-deep/80 p-2.5 font-mono text-[11px] text-ink-secondary',
          className
        )}
      >
        {emptyText}
      </div>
    );
  }

  const unwrapped = unwrapMcpResponse(data);

  if (!unwrapped.isMcpEnvelope) {
    return <JsonPayloadBox data={unwrapped.rawObj} emptyText={emptyText} className={className} />;
  }

  const httpStatus = unwrapped.meta?.http_status;
  const statusNum = typeof httpStatus === 'number' ? httpStatus : Number(httpStatus);
  const hasHttpStatus = Number.isFinite(statusNum) && statusNum > 0;
  const isErrorState = unwrapped.isError || (hasHttpStatus && statusNum >= 400);
  const requestId =
    (typeof unwrapped.meta?.x_request_id === 'string' && unwrapped.meta.x_request_id) || null;
  const location =
    (typeof unwrapped.meta?.location === 'string' && unwrapped.meta.location) || null;

  const parsedCopyValue =
    unwrapped.items.length === 1
      ? unwrapped.items[0].parsed !== undefined
        ? formatCopyText(unwrapped.items[0].parsed)
        : unwrapped.items[0].text ?? ''
      : formatCopyText(
          unwrapped.items.map((it) => (it.parsed !== undefined ? it.parsed : it.text ?? it.rawItem))
        );

  const activeText = showRaw ? formatCopyText(unwrapped.rawObj) : parsedCopyValue;

  const handleCopy = async () => {
    if (!activeText) return;
    if (await copyToClipboard(activeText)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-bg-deep/80 font-mono text-[11px]',
        className
      )}
    >
      {/* Compact metadata + Raw/Copy strip */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span
            className={cn(
              'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold border',
              isErrorState
                ? 'border-signal-stopped/30 bg-signal-stopped/10 text-signal-stopped'
                : 'border-signal-healthy/30 bg-signal-healthy/10 text-signal-healthy'
            )}
          >
            {hasHttpStatus ? `HTTP ${statusNum}` : isErrorState ? 'ERROR' : 'OK'}
          </span>
          {requestId && (
            <span className="text-[10px] text-ink-secondary truncate" title={`x_request_id: ${requestId}`}>
              req:{requestId}
            </span>
          )}
          {location && (
            <span className="text-[10px] text-sky-300/80 truncate max-w-[180px]" title={location}>
              {location}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowRaw((prev) => !prev)}
            title={showRaw ? 'Show unwrapped payload' : 'Show raw MCP envelope'}
            className={cn(
              'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] transition-colors cursor-pointer',
              showRaw
                ? 'border-accent/40 bg-accent/15 text-accent'
                : 'border-white/[0.08] bg-white/[0.04] text-ink-secondary hover:bg-white/[0.1] hover:text-ink-primary'
            )}
          >
            <Code2 className="h-2.5 w-2.5" />
            <span>{showRaw ? 'Parsed' : 'Raw'}</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            title="Copy payload"
            className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-ink-secondary hover:bg-white/[0.1] hover:text-ink-primary transition-colors cursor-pointer"
          >
            {copied ? <Check className="h-2.5 w-2.5 text-signal-healthy" /> : <Copy className="h-2.5 w-2.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {/* Scrollable payload body */}
      <div className="flex-1 overflow-auto p-2.5 space-y-2">
        {showRaw ? (
          <div className="whitespace-pre-wrap break-words">
            {renderHighlightedJson(formatCopyText(unwrapped.rawObj))}
          </div>
        ) : unwrapped.items.length === 0 ? (
          <span className="text-ink-secondary">{emptyText}</span>
        ) : (
          unwrapped.items.map((item, idx) => (
            <div key={idx} className={idx > 0 ? 'border-t border-white/[0.06] pt-2' : undefined}>
              {item.parsed !== undefined ? (
                <div className="whitespace-pre-wrap break-words">
                  {renderHighlightedJson(formatCopyText(item.parsed))}
                </div>
              ) : (
                <pre className="whitespace-pre-wrap break-words text-emerald-300 leading-relaxed">
                  {item.text ?? ''}
                </pre>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

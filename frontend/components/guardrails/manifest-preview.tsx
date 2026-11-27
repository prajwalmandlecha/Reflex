'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface ManifestPreviewProps {
  content: string;
  language?: string;
  title?: string;
  filename?: string;
  maxHeight?: string;
}

export function ManifestPreview({
  content,
  language = 'yaml',
  title,
  filename = 'guardrails.yaml',
  maxHeight = '450px',
}: ManifestPreviewProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (!content) return;
    try {
      await navigator.clipboard?.writeText(content);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in non-secure context
    }
  };

  const handleDownload = () => {
    if (!content) return;
    const mimeType =
      language === 'json' ? 'application/json;charset=utf-8' : 'text/yaml;charset=utf-8';
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b1018] font-mono text-xs">
      {(title || filename) && (
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5">
          <span className="truncate text-[11px] font-medium tracking-wide text-ink-secondary">
            {title || filename}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!content}
              onClick={handleCopy}
              className="h-7 px-2 text-[11px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink-primary"
            >
              {copied ? (
                <>
                  <Check className="mr-1 h-3.5 w-3.5 text-signal-healthy" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="mr-1 h-3.5 w-3.5" />
                  Copy
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!content}
              onClick={handleDownload}
              className="h-7 px-2 text-[11px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink-primary"
            >
              <Download className="mr-1 h-3.5 w-3.5" />
              Download
            </Button>
          </div>
        </div>
      )}
      <div
        className="overflow-auto bg-[#0f1622]/60 p-3.5 leading-relaxed select-text"
        style={{ maxHeight }}
      >
        <pre className="whitespace-pre font-mono text-xs text-ink-primary">
          {content || '# Empty manifest'}
        </pre>
      </div>
    </div>
  );
}

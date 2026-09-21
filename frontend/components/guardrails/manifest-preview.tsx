"use client";

import React, { useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ManifestPreviewProps {
  content: string;
  language?: string;
  title?: string;
  filename?: string;
  maxHeight?: string;
}

export function ManifestPreview({
  content,
  language = "yaml",
  title,
  filename = "guardrails.yaml",
  maxHeight = "450px",
}: ManifestPreviewProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const blob = new Blob([content], { type: "text/yaml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-md border border-white/10 bg-slate-950 overflow-hidden font-mono text-xs">
      {(title || filename) && (
        <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.03] px-3 py-2">
          <span className="text-ink-secondary text-[11px] font-medium tracking-wide">
            {title || filename}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCopy}
              className="h-7 px-2 text-[11px] text-ink-secondary hover:text-white"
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
              variant="ghost"
              size="sm"
              onClick={handleDownload}
              className="h-7 px-2 text-[11px] text-ink-secondary hover:text-white"
            >
              <Download className="mr-1 h-3.5 w-3.5" />
              Download
            </Button>
          </div>
        </div>
      )}
      <div
        className="overflow-auto p-3 text-slate-200 leading-relaxed select-text"
        style={{ maxHeight }}
      >
        <pre className="whitespace-pre font-mono text-xs text-ink-primary">
          {content}
        </pre>
      </div>
    </div>
  );
}

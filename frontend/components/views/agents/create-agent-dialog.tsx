'use client';

import { useState, useMemo, useEffect } from 'react';
import { copyToClipboard } from '@/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import type { AgentClass } from '@/lib/types';
import { api } from '@/lib/api';
import { Wrench, Key, Copy, Check } from 'lucide-react';

export function CreateAgentDialog({
  open,
  onOpenChange,
  classes,
  onComplete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classes: AgentClass[];
  onComplete: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary">
        <DialogHeader>
          <DialogTitle className="font-mono text-sm text-ink-primary">
            Register agent
          </DialogTitle>
        </DialogHeader>
        <CreateInstanceForm
          classes={classes}
          onCancel={() => onOpenChange(false)}
          onComplete={() => {
            onOpenChange(false);
            onComplete();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function CreateInstanceForm({
  classes,
  onCancel,
  onComplete,
}: {
  classes: AgentClass[];
  onCancel: () => void;
  onComplete: () => void;
}) {
  const [classId, setClassId] = useState(classes[0]?.id || '');
  const [mintedToken, setMintedToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!classId && classes.length > 0) {
      setClassId(classes[0].id);
    }
  }, [classes, classId]);

  const selectedClass = useMemo(() => classes.find((c) => c.id === classId), [classes, classId]);
  const classTools = useMemo(
    () => selectedClass?.allowedTools || selectedClass?.defaultAllowedTools || [],
    [selectedClass]
  );
  const [selectedTools, setSelectedTools] = useState<string[]>(classTools);
  const [useScopeDown, setUseScopeDown] = useState(false);

  useEffect(() => {
    setSelectedTools(classTools);
  }, [classTools]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!classId) {
      setError('Please select a Class.');
      return;
    }

    setLoading(true);
    try {
      const toolOverrides = useScopeDown ? selectedTools : null;
      const res = await api.registerAgentInstance({
        class_id: classId,
        status: 'active',
        tool_overrides: toolOverrides,
      } as any);

      if (res && res.jwt_token) {
        setMintedToken(res.jwt_token);
      } else {
        onComplete();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to register agent instance');
    } finally {
      setLoading(false);
    }
  };

  const copyToken = async () => {
    const ok = await copyToClipboard(mintedToken);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (mintedToken) {
    return (
      <div className="space-y-4 pt-2">
        <div className="flex items-center gap-2 text-emerald-400 font-mono text-xs border border-emerald-500/20 bg-emerald-500/10 p-3 rounded">
          <Key className="h-4 w-4 shrink-0" />
          <span>Agent Instance Registered! JWT Token generated:</span>
        </div>

        <div>
          <Label className="text-xs text-ink-secondary mb-1 block">
            Agent JWT Bearer Token (Pass in Authorization Header)
          </Label>
          <textarea
            readOnly
            value={mintedToken}
            className="h-28 w-full border border-white/[0.08] bg-bg-deep/80 p-2.5 font-mono text-[11px] leading-relaxed rounded-lg text-accent select-text focus:outline-none"
          />
        </div>

        <div className="flex justify-between items-center pt-2">
          <Button
            type="button"
            onClick={copyToken}
            className="border border-accent/35 bg-accent/15 text-accent hover:bg-accent/25 text-xs font-mono font-semibold px-4 h-8 cursor-pointer"
          >
            {copied ? <Check className="h-4 w-4 mr-2" /> : <Copy className="h-4 w-4 mr-2" />}
            {copied ? 'Copied!' : 'Copy JWT Token'}
          </Button>

          <Button
            type="button"
            onClick={onComplete}
            className="border border-white/[0.08] bg-white/[0.06] text-ink-primary hover:bg-white/[0.12] text-xs font-mono cursor-pointer"
          >
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pt-2">
      {error && (
        <div className="border border-rose-500/30 bg-rose-500/10 p-2.5 rounded-lg font-mono text-xs text-rose-400">
          {error}
        </div>
      )}

      {classes.length === 0 ? (
        <div className="border border-amber-500/30 bg-amber-500/10 p-3 rounded-lg text-xs text-amber-300">
          No agent classes exist yet. Create an Agent Class first before registering an instance.
        </div>
      ) : (
        <>
          <div>
            <Label className="text-xs text-ink-secondary">Assigned Agent Class</Label>
            <Select value={classId} onValueChange={setClassId}>
              <SelectTrigger className="mt-1 border-white/[0.08] bg-white/[0.03] font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary font-mono text-xs">
                {classes.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} ({c.id})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <Label className="text-xs text-ink-secondary flex items-center gap-1.5">
                <Wrench className="h-3 w-3 text-accent" />
                Tool Governance
              </Label>
              <button
                type="button"
                onClick={() => {
                  if (!useScopeDown) setSelectedTools(classTools);
                  setUseScopeDown(!useScopeDown);
                }}
                className="font-mono text-[11px] text-accent hover:underline cursor-pointer"
              >
                {useScopeDown ? 'Reset to Inherit All' : 'Scope Down Tools'}
              </button>
            </div>

            {useScopeDown ? (
              <div className="border border-white/[0.08] bg-white/[0.03] p-3 rounded-lg space-y-2">
                <p className="text-xs text-ink-secondary">
                  Select allowed tools from class permissions ({classTools.length} available):
                </p>
                {classTools.length === 0 ? (
                  <p className="font-mono text-[11px] text-amber-400/80">No tools configured on parent class.</p>
                ) : (
                  <>
                    {selectedTools.length === 0 && (
                      <p className="border border-rose-500/20 bg-rose-500/10 p-1.5 rounded font-mono text-[11px] text-rose-400">
                        0 tools selected: this instance will be blocked from calling any tool.
                      </p>
                    )}
                    <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                      {classTools.map((tool) => (
                        <label key={tool} className="flex items-center gap-2 cursor-pointer font-mono text-xs text-ink-primary">
                          <input
                            type="checkbox"
                            checked={selectedTools.includes(tool)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedTools([...selectedTools, tool]);
                              } else {
                                setSelectedTools(selectedTools.filter((t) => t !== tool));
                              }
                            }}
                            className="rounded border-white/20 bg-[#0b1018] accent-accent"
                          />
                          <span className={selectedTools.includes(tool) ? 'text-accent' : 'text-ink-secondary line-through'}>
                            {tool}
                          </span>
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="border border-white/[0.08] bg-white/[0.02] p-2.5 rounded-lg text-xs text-ink-secondary flex items-center justify-between">
                <span>Inheriting all {classTools.length} tool(s) from class</span>
                <span className="text-signal-healthy text-[11px] font-mono font-semibold">Full Inheritance</span>
              </div>
            )}
          </div>
        </>
      )}

      <div className="flex justify-end gap-2 pt-3">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          className="border-white/[0.08] bg-transparent text-ink-secondary hover:text-ink-primary hover:bg-white/[0.05] text-xs cursor-pointer"
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={loading || classes.length === 0}
          className="border border-accent/35 bg-accent/15 text-accent hover:bg-accent/25 text-xs font-mono font-semibold px-5 h-8 cursor-pointer disabled:opacity-40"
        >
          {loading ? 'Registering…' : 'Register agent'}
        </Button>
      </div>
    </form>
  );
}

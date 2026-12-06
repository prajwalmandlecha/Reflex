'use client';

import { useState, useMemo, useEffect } from 'react';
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
import { AgentConnectionSnippet } from '@/components/views/agents/connection-snippet';
import type { AgentClass, AgentInstance } from '@/lib/types';
import { api } from '@/lib/api';
import { Wrench, CheckCircle2 } from 'lucide-react';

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
  const [createdAgent, setCreatedAgent] = useState<AgentInstance | null>(null);

  useEffect(() => {
    if (!open) {
      setCreatedAgent(null);
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={`${createdAgent ? 'max-w-2xl' : 'max-w-lg'} border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary`}
      >
        <DialogHeader>
          <DialogTitle className="font-mono text-sm text-ink-primary">
            {createdAgent ? 'Connect agent' : 'Register agent'}
          </DialogTitle>
        </DialogHeader>
        <CreateInstanceForm
          classes={classes}
          createdAgent={createdAgent}
          onCreated={setCreatedAgent}
          onCancel={() => onOpenChange(false)}
          onComplete={() => {
            setCreatedAgent(null);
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
  createdAgent,
  onCreated,
  onCancel,
  onComplete,
}: {
  classes: AgentClass[];
  createdAgent: AgentInstance | null;
  onCreated: (agent: AgentInstance) => void;
  onCancel: () => void;
  onComplete: () => void;
}) {
  const [classId, setClassId] = useState(classes[0]?.id || '');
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

      if (res) {
        onCreated({
          ...res,
          classId: res.classId || res.class_id || classId,
          status: res.status || 'active',
          lastAction: res.lastAction || 'Registered',
          lastSeen: res.lastSeen || 'Just now',
          tool_overrides: res.tool_overrides ?? toolOverrides,
        });
      } else {
        onComplete();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to register agent instance');
    } finally {
      setLoading(false);
    }
  };

  if (createdAgent) {
    return (
      <div className="space-y-4 pt-2 min-w-0">
        <div className="flex items-start gap-2.5 text-emerald-400 font-mono text-xs border border-emerald-500/20 bg-emerald-500/10 p-3 rounded-lg">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-semibold">
              Agent <span className="text-white">{createdAgent.id}</span> registered
            </div>
            <div className="font-sans text-[11px] text-ink-secondary">
              Connect using OAuth 2.1 PKCE below — no static JWT token required. Use the Static Token tab only for headless/CI scripts.
            </div>
          </div>
        </div>

        <AgentConnectionSnippet
          agent={createdAgent}
          cls={selectedClass}
          token={createdAgent.jwt_token}
        />

        <div className="flex justify-end pt-1">
          <Button
            type="button"
            onClick={onComplete}
            className="border border-accent/35 bg-accent/15 text-accent hover:bg-accent/25 text-xs font-mono font-semibold px-5 h-8 cursor-pointer"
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

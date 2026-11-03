'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import yaml from 'js-yaml';
import dynamic from 'next/dynamic';
import { cn } from '@/lib/utils';
import { Panel } from '@/components/gov/panel';
import { StatusBadge } from '@/components/gov/status-badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type {
  Policy,
  AgentClass,
  AgentInstance,
  BankConnection,
  BankTool,
  GuardrailVersion,
  GuardrailValidationResult,
} from '@/lib/types';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import {
  Play,
  CheckCircle2,
  XCircle,
  FlaskConical,
  AlertTriangle,
  Layers,
  User,
  Shield,
  History,
  Download,
  Upload,
  Code2,
  Sparkles,
  RefreshCw,
  GitCompare,
  FileCode,
  Check,
  Plus,
} from 'lucide-react';
import { VersionTimelineDrawer } from '@/components/guardrails/version-timeline';
import { ImportDialog } from '@/components/guardrails/import-dialog';
import { ManifestPreview } from '@/components/guardrails/manifest-preview';

// Dynamic import for Monaco Editor to avoid SSR hydration issues
const MonacoEditor = dynamic(() => import('@monaco-editor/react'), {
  ssr: false,
  loading: () => (
    <div className="flex h-[560px] w-full items-center justify-center bg-slate-950 font-mono text-xs text-ink-secondary">
      <RefreshCw className="mr-2 h-4 w-4 animate-spin text-cyan-400" />
      Loading YAML Editor & Language Server...
    </div>
  ),
});

// Built-in starter templates for one-click loading
const TEMPLATES: Record<string, string> = {
  baseline: `# yaml-language-server: $schema=http://localhost:8000/api/v1/guardrails/schema.json
schema_version: "1.0"

metadata:
  name: "Fleet Global Security Floor"
  scope: "global"
  description: "Baseline guardrails, hard velocity ceilings, and wire parameter constraints"

permissions:
  allowed_tools:
    - bk-transfer
    - bk-accounts
    - bk-txs

rules:
  - name: "Block Large Wire Transfers"
    description: "Deny transfers over $1,000 without human approval"
    action: bk-transfer
    effect: deny
    conditions:
      - field: amount_cents
        operator: gt
        value: 100000

limits:
  bk-transfer:
    rate_limit:
      max_calls: 30
      window_seconds: 60
    params:
      amount_cents:
        max: 100000
        daily_cents: 5000000

shared_limits: {}
`,
  strict_banking: `# yaml-language-server: $schema=http://localhost:8000/api/v1/guardrails/schema.json
schema_version: "1.0"

metadata:
  name: "Strict Banking & Velocity Controls"
  scope: "global"
  description: "Blocks account freezes, caps transfers at $500, and enforces velocity limits"

permissions:
  allowed_tools:
    - bk-transfer
    - bk-accounts
    - bk-freeze

rules:
  - name: "Block Account Freezes"
    description: "Freezes are teller-only actions — agents may never freeze"
    action: bk-freeze
    effect: deny
    conditions: []

  - name: "Cap High Value Transfers"
    description: "Agents cannot move more than $500 in a single transfer"
    action: bk-transfer
    effect: deny
    conditions:
      - field: amount
        operator: gt
        value: 500

limits:
  bk-transfer:
    rate_limit:
      max_calls: 5
      window_seconds: 60
    params:
      amount:
        max: 500
        daily_cents: 250000

shared_limits: {}
`,
  read_only: `# yaml-language-server: $schema=http://localhost:8000/api/v1/guardrails/schema.json
schema_version: "1.0"

metadata:
  name: "Read-Only Surveillance Mode"
  scope: "global"
  description: "Permits account lookup and telemetry but strictly blocks money movement"

permissions:
  allowed_tools:
    - bk-accounts
    - bk-txs
    - bk-rates

rules:
  - name: "Block Any Money Transfer"
    action: bk-transfer
    effect: deny
    conditions: []

limits: {}
shared_limits: {}
`,
};

export function PoliciesView({
  policies,
  classes,
  instances = [],
  onRefresh,
}: {
  policies: Policy[];
  classes: AgentClass[];
  instances?: AgentInstance[];
  onRefresh?: () => void;
}) {
  const { hasPermission, user } = useAuth();
  const canDeploy = hasPermission('policies:create') || hasPermission('policies:update');

  // Scope state
  const [scopeType, setScopeType] = useState<'global' | 'class' | 'instance'>('global');
  const [selectedClassId, setSelectedClassId] = useState<string>(classes[0]?.id || '');
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(instances[0]?.id || '');

  const activeScope = useMemo(() => {
    if (scopeType === 'class') return `class:${selectedClassId || 'default'}`;
    if (scopeType === 'instance') return `instance:${selectedInstanceId || 'default'}`;
    return 'global';
  }, [scopeType, selectedClassId, selectedInstanceId]);

  // Editor content & validation state
  const [yamlContent, setYamlContent] = useState<string>(TEMPLATES.baseline);
  const [validationResult, setValidationResult] = useState<GuardrailValidationResult | null>(null);
  const [validating, setValidating] = useState<boolean>(false);
  const [deploying, setDeploying] = useState<boolean>(false);
  const [latestVersion, setLatestVersion] = useState<GuardrailVersion | null>(null);

  // Available Tools
  const [allTools, setAllTools] = useState<BankTool[]>([]);
  useEffect(() => {
    api.getAllTools().then(setAllTools).catch(() => {});
  }, []);

  // Modals & Drawers
  const [showTimelineDrawer, setShowTimelineDrawer] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showDiffModal, setShowDiffModal] = useState(false);
  const [liveYaml, setLiveYaml] = useState<string>('');
  const [regoViewOpen, setRegoViewOpen] = useState(false);

  // Editor ref for inserting snippets
  const editorRef = useRef<any>(null);

  // Fetch current live manifest for active scope. activeScope is
  // "class:<id>" or "instance:<id>" or "global" — split into scope + target
  // so class/instance scopes fetch THEIR manifest instead of silently
  // falling back to the baseline template (the old behavior: the Agent
  // Class tab always showed the global baseline and never the class's
  // actual guardrails).
  const loadActiveScopeManifest = async (scope: string) => {
    const [scopeKind, scopeTarget] = scope.split(':');
    try {
      const res = await api.exportGuardrail(scopeKind, scopeTarget || undefined);
      const text = typeof res === 'string' ? res : JSON.stringify(res, null, 2);
      if (text && text.trim().length > 10) {
        setYamlContent(text);
        setLiveYaml(text);
      } else {
        setYamlContent(TEMPLATES.baseline);
        setLiveYaml(TEMPLATES.baseline);
      }
    } catch {
      setYamlContent(TEMPLATES.baseline);
    }

    const [versionsScopeKind, versionsScopeTarget] = scope.split(':');
    api
      .getGuardrailVersions(versionsScopeKind, versionsScopeTarget || undefined)
      .then((vers) => {
        if (vers && vers.length > 0) setLatestVersion(vers[0]);
        else setLatestVersion(null);
      })
      .catch(() => setLatestVersion(null));
  };

  useEffect(() => {
    loadActiveScopeManifest(activeScope);
  }, [activeScope]);

  // Live validation on keystroke (debounced 300ms)
  useEffect(() => {
    const timer = setTimeout(async () => {
      if (!yamlContent.trim()) return;
      setValidating(true);
      try {
        const res = await api.validateGuardrail({ manifest_yaml: yamlContent });
        setValidationResult(res);
      } catch (err: any) {
        setValidationResult({
          valid: false,
          errors: [err.message || 'Validation request failed'],
          warnings: [],
          compiled_rego: '',
        });
      } finally {
        setValidating(false);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [yamlContent]);

  // Deploy handler
  const handleDeploy = async () => {
    setDeploying(true);
    try {
      const res = await api.importGuardrail({
        manifest_yaml: yamlContent,
        change_summary: `Console update to ${activeScope}`,
      });
      setLatestVersion(res);
      setLiveYaml(yamlContent);
      if (onRefresh) onRefresh();
      alert(`✓ Deployed version v${res.version} successfully! Active immediately in OPA gateway.`);
    } catch (err: any) {
      alert(`Deploy failed: ${err.message}`);
    } finally {
      setDeploying(false);
    }
  };

  // Monaco autocomplete setup
  const handleEditorDidMount = (editor: any, monaco: any) => {
    editorRef.current = editor;

    // Register YAML completion items
    monaco.languages.registerCompletionItemProvider('yaml', {
      provideCompletionItems: (model: any, position: any) => {
        const word = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };

        const suggestions: any[] = [];

        // Tool names
        allTools.forEach((t) => {
          suggestions.push({
            label: t.name,
            kind: monaco.languages.CompletionItemKind.Function,
            documentation: t.description || `MCP Tool: ${t.name}`,
            insertText: t.name,
            range,
          });
        });

        // Condition operators
        const ops = ['gt', 'gte', 'lt', 'lte', 'eq', 'ne', 'contains', 'in_list', 'outside_hours'];
        ops.forEach((op) => {
          suggestions.push({
            label: `operator: ${op}`,
            kind: monaco.languages.CompletionItemKind.Keyword,
            insertText: `operator: ${op}`,
            range,
          });
        });

        // Quick Snippets
        suggestions.push({
          label: 'snippet:rule-deny',
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: [
            '- name: "${1:Block rule}"',
            '  action: ${2:bk-transfer}',
            '  effect: deny',
            '  conditions:',
            '    - field: ${3:amount}',
            '      operator: ${4:gt}',
            '      value: ${5:500}',
          ].join('\n'),
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          documentation: 'Insert a new OPA deny rule with conditions',
          range,
        });

        suggestions.push({
          label: 'snippet:tool-ceiling',
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: [
            '${1:bk-transfer}:',
            '  rate_limit:',
            '    max_calls: ${2:30}',
            '    window_seconds: ${3:60}',
            '  params:',
            '    ${4:amount}:',
            '      max: ${5:500}',
            '      daily_cents: ${6:5000000}',
          ].join('\n'),
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          documentation: 'Insert rate limit and parameter ceiling for a tool',
          range,
        });

        return { suggestions };
      },
    });
  };

  // Helper to insert snippet at current cursor or end
  const insertSnippet = (snippet: string) => {
    // Structured insert: parse the current YAML, merge the snippet object into
    // the right section, re-serialize. Caret-position text injection shreds
    // the document whenever the cursor sits inside another block.
    try {
      const doc = yaml.load(yamlContent) as Record<string, any> | null;
      if (doc && typeof doc === 'object') {
        const parsedSnippet = yaml.load(snippet) as any;
        if (Array.isArray(parsedSnippet)) {
          // rule list item → append to rules
          doc.rules = [...(doc.rules || []), ...parsedSnippet];
        } else if (parsedSnippet && typeof parsedSnippet === 'object') {
          // limits-style fragment → deep-merge per tool key
          for (const [tool, cfg] of Object.entries(parsedSnippet)) {
            const existing = (doc.limits || {})[tool] || {};
            doc.limits = { ...(doc.limits || {}), [tool]: { ...existing, ...(cfg as object) } };
          }
        }
        setYamlContent(yaml.dump(doc, { noRefs: true, lineWidth: -1 }));
        editorRef.current?.focus();
        return;
      }
    } catch {
      // fall through to caret insert if the current content isn't valid YAML
    }
    if (editorRef.current) {
      const position = editorRef.current.getPosition();
      editorRef.current.executeEdits('snippet', [
        {
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column,
          },
          text: `\n${snippet}\n`,
          forceMoveMarkers: true,
        },
      ]);
      editorRef.current.focus();
    } else {
      setYamlContent((prev) => `${prev}\n${snippet}\n`);
    }
  };

  // Interactive Test Sandbox State — schema-driven per selected tool
  const [testToolAction, setTestToolAction] = useState<string>('bk-transfer');
  const [testAmount, setTestAmount] = useState<number>(150000);
  const [testParamsJson, setTestParamsJson] = useState<string>(
    JSON.stringify({ amount: 1500 }, null, 2)
  );
  const [testMode, setTestMode] = useState<'quick' | 'raw'>('quick');

  // Derive the selected tool's input schema so the sandbox sends fields the
  // tool actually accepts — not a hardcoded amount_cents payload.
  const testToolSchema = useMemo(() => {
    const t = allTools.find((x) => x.name === testToolAction);
    const schema = (t?.input_schema || {}) as Record<string, any>;
    const props = (schema.properties || {}) as Record<string, any>;
    const required = new Set<string>(schema.required || []);
    for (const key of ['anyOf', 'oneOf', 'allOf']) {
      for (const branch of (schema[key] || []) as any[]) {
        branch?.required?.forEach((f: string) => required.add(f));
      }
    }
    return { props: Object.entries(props), required };
  }, [allTools, testToolAction]);

  const sliderParam = useMemo(() => {
    // The slider drives the tool's primary numeric param (amount-like first)
    const numeric = testToolSchema.props.filter(([, def]) => {
      const type = ((def as any)?.type || '') as string;
      return type === 'number' || type === 'integer';
    }) as [string, any][];
    if (numeric.length === 0) return null;
    const moneyish = numeric.find(([n]) => n === 'amount' || n.endsWith('_cents') || n.toLowerCase().includes('amount'));
    return (moneyish || numeric[0])[0];
  }, [testToolSchema]);

  const sampleValue = (name: string, def: any): any => {
    const type = (def?.type || '') as string;
    if (type === 'number' || type === 'integer') return name === sliderParam ? testAmount : 1;
    if (type === 'boolean') return false;
    if (type === 'array') return [];
    // strings: plausible placeholders by name shape
    if (/id$/i.test(name) || /^id/i.test(name)) return 'acc1';
    if (/currency/i.test(name)) return 'USD';
    if (/note|desc/i.test(name)) return 'sandbox test';
    return `test-${name}`;
  };

  const buildTestArgs = (): Record<string, any> => {
    const args: Record<string, any> = {};
    for (const [name, def] of testToolSchema.props) {
      args[name] = name === sliderParam ? testAmount : sampleValue(name, def);
    }
    return args;
  };

  // Regenerate the payload whenever the tool changes
  useEffect(() => {
    setTestParamsJson(JSON.stringify(buildTestArgs(), null, 2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testToolAction, testAmount, allTools.length]);
  const [testEvaluating, setTestEvaluating] = useState<boolean>(false);
  const [testDecision, setTestDecision] = useState<{
    allowed: boolean;
    decision: string;
    reasons: string[];
  } | null>(null);

  const handleRunSandbox = async () => {
    setTestEvaluating(true);
    setTestDecision(null);
    try {
      let args: any;
      if (testMode === 'quick') {
        args = buildTestArgs();
      } else {
        args = JSON.parse(testParamsJson);
      }

      const res = await api.testPolicyInput({
        rego_source: validationResult?.compiled_rego || undefined,
        input_payload: {
          action: testToolAction,
          arguments: args,
          params: args,
          allowed_tools: allTools.map((t) => t.name),
        },
      });

      setTestDecision({
        allowed: res.allowed,
        decision: res.decision || (res.allowed ? 'ALLOW' : 'DENY'),
        reasons: res.reasons || [],
      });
    } catch (e: any) {
      setTestDecision({
        allowed: false,
        decision: 'DENY',
        reasons: [`Execution error: ${e.message}`],
      });
    } finally {
      setTestEvaluating(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      {/* Scope Selector & Global Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/5 pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-cyan-400" />
            <h2 className="font-mono text-base font-bold text-ink-primary">
              Fleet Guardrails
            </h2>
          </div>

          <div className="h-4 w-[1px] bg-white/10" />

          {/* Scope Selector Tabs */}
          <div className="flex items-center rounded-lg border border-white/10 bg-slate-900/80 p-1 font-mono text-xs">
            <button
              type="button"
              onClick={() => setScopeType('global')}
              className={cn(
                'flex items-center gap-1.5 rounded px-2.5 py-1 transition-colors',
                scopeType === 'global' ? 'bg-cyan-500/20 font-semibold text-cyan-300' : 'text-ink-secondary hover:text-white'
              )}
            >
              <Shield className="h-3 w-3" />
              Global Fleet
            </button>
            <button
              type="button"
              onClick={() => setScopeType('class')}
              className={cn(
                'flex items-center gap-1.5 rounded px-2.5 py-1 transition-colors',
                scopeType === 'class' ? 'bg-cyan-500/20 font-semibold text-cyan-300' : 'text-ink-secondary hover:text-white'
              )}
            >
              <Layers className="h-3 w-3" />
              Agent Class
            </button>
          </div>

          {/* Secondary Selectors for Class or Instance */}
          {scopeType === 'class' && (
            <Select value={selectedClassId} onValueChange={setSelectedClassId}>
              <SelectTrigger className="h-8 w-[180px] border-white/10 bg-slate-900 font-mono text-xs text-white">
                <SelectValue placeholder="Select Class" />
              </SelectTrigger>
              <SelectContent className="border-border bg-slate-900 text-white">
                {classes.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} ({c.id})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowTimelineDrawer(true)}
            className="h-8 border-white/10 bg-white/5 font-mono text-xs text-ink-secondary hover:text-white"
          >
            <History className="mr-1.5 h-3.5 w-3.5 text-amber-400" />
            History
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowDiffModal(true)}
            className="h-8 border-white/10 bg-white/5 font-mono text-xs text-ink-secondary hover:text-white"
          >
            <GitCompare className="mr-1.5 h-3.5 w-3.5 text-cyan-400" />
            Diff vs Live
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowExportModal(true)}
            className="h-8 border-white/10 bg-white/5 font-mono text-xs text-ink-secondary hover:text-white"
          >
            <Download className="mr-1.5 h-3.5 w-3.5 text-emerald-400" />
            Export
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowImportDialog(true)}
            className="h-8 border-white/10 bg-white/5 font-mono text-xs text-ink-secondary hover:text-white"
          >
            <Upload className="mr-1.5 h-3.5 w-3.5 text-violet-400" />
            Import
          </Button>

          {canDeploy && (
            <Button
              size="sm"
              disabled={deploying || validationResult?.valid === false}
              onClick={handleDeploy}
              className="h-8 border border-cyan-500/40 bg-cyan-500 px-4 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              <Check className="mr-1.5 h-3.5 w-3.5" />
              {deploying ? 'Deploying...' : 'Deploy Guardrail'}
            </Button>
          )}
        </div>
      </div>

      {/* Main Dual-Pane Workspace */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* LEFT PANE: Monaco YAML Editor (7 cols) */}
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-slate-950 p-3 lg:col-span-7">
          {/* Quick Snippet Bar & Template Selector */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-ink-secondary">
                Insert Snippet:
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  insertSnippet(
                    '  - name: "Block rule"\n    action: bk-transfer\n    effect: deny\n    conditions:\n      - field: amount\n        operator: gt\n        value: 500'
                  )
                }
                className="h-6 border-white/10 bg-white/5 px-2 text-xs text-ink-secondary hover:text-cyan-300"
              >
                + Rule
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  insertSnippet(
                    '    params:\n      amount:\n        max: 500\n        daily_cents: 250000'
                  )
                }
                className="h-6 border-white/10 bg-white/5 px-2 text-xs text-ink-secondary hover:text-cyan-300"
              >
                + Ceiling
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  insertSnippet(
                    '    rate_limit:\n      max_calls: 30\n      window_seconds: 60'
                  )
                }
                className="h-6 border-white/10 bg-white/5 px-2 text-xs text-ink-secondary hover:text-cyan-300"
              >
                + Rate Limit
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  insertSnippet(
                    '  - name: "Enforce Business Hours"\n    action: bk-transfer\n    effect: deny\n    conditions:\n      - field: time\n        operator: outside_hours\n        value: "09:00-17:00"'
                  )
                }
                className="h-6 border-white/10 bg-white/5 px-2 text-xs text-ink-secondary hover:text-cyan-300"
              >
                + Hours
              </Button>
            </div>

            {/* Quick Templates Selector */}
            <Select onValueChange={(val) => TEMPLATES[val] && setYamlContent(TEMPLATES[val])}>
              <SelectTrigger className="h-6 w-[150px] border-white/10 bg-slate-900 font-mono text-[11px] text-cyan-400">
                <Sparkles className="mr-1 h-3 w-3" />
                <SelectValue placeholder="Examples" />
              </SelectTrigger>
              <SelectContent className="border-border bg-slate-900 text-white">
                <SelectItem value="baseline">Default Baseline</SelectItem>
                <SelectItem value="strict_banking">Strict Banking</SelectItem>
                <SelectItem value="read_only">Read-Only Guard</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Monaco Editor Container */}
          <div className="overflow-hidden rounded border border-white/5 bg-slate-950">
            <MonacoEditor
              height="550px"
              language="yaml"
              theme="vs-dark"
              value={yamlContent}
              onChange={(val) => setYamlContent(val || '')}
              onMount={handleEditorDidMount}
              options={{
                fontSize: 12,
                fontFamily: 'JetBrains Mono, Fira Code, monospace',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                tabSize: 2,
                formatOnPaste: true,
                formatOnType: true,
                suggestOnTriggerCharacters: true,
                quickSuggestions: true,
                lineNumbersMinChars: 3,
                glyphMargin: false,
                folding: true,
              }}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-ink-secondary">
            <span>
              Autocomplete:{' '}
              <span className="text-cyan-400">tool names, parameters &amp; ceilings</span>
            </span>
            <span>Schema-aware for {allTools.length} connected tools</span>
          </div>
        </div>

        {/* RIGHT PANE: Live Validator & Interactive Sandbox (5 cols) */}
        <div className="flex flex-col gap-4 lg:col-span-5">
          {/* Live Validation Card */}
          <div className="rounded-lg border border-border bg-slate-950 p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-white/5 pb-2">
              <div className="flex items-center gap-2">
                <Code2 className="h-4 w-4 text-cyan-400" />
                <span className="font-mono text-xs font-bold text-ink-primary">
                  Validation
                </span>
              </div>
              <div className="flex items-center gap-2">
                {validating ? (
                  <span className="font-mono text-[11px] text-amber-400 animate-pulse">Compiling...</span>
                ) : validationResult?.valid ? (
                  <span className="flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-400 border border-emerald-500/20">
                    <CheckCircle2 className="h-3 w-3" />
                    Valid
                  </span>
                ) : (
                  <span className="flex items-center gap-1 rounded bg-rose-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-400 border border-rose-500/20">
                    <XCircle className="h-3 w-3" />
                    Syntax Error
                  </span>
                )}
              </div>
            </div>

            {/* Validation Errors or OPA Preview Toggle */}
            {validationResult?.errors && validationResult.errors.length > 0 ? (
              <div className="rounded border border-rose-500/20 bg-rose-500/10 p-3 font-mono text-xs text-rose-400 space-y-1">
                {validationResult.errors.map((err, idx) => (
                  <div key={idx}>• {err}</div>
                ))}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-ink-secondary">
                  <span>Compiled Rego Rules:</span>
                  <button
                    type="button"
                    onClick={() => setRegoViewOpen(!regoViewOpen)}
                    className="text-cyan-400 hover:underline cursor-pointer"
                  >
                    {regoViewOpen ? 'Hide compiled rules' : 'View compiled rules'}
                  </button>
                </div>

                {regoViewOpen && (
                  <pre className="max-h-44 overflow-auto rounded border border-white/5 bg-slate-900/90 p-2.5 font-mono text-[11px] text-cyan-200">
                    {validationResult?.compiled_rego || '# No compiled rules generated'}
                  </pre>
                )}
              </div>
            )}
          </div>

          {/* Interactive Testcase Sandbox Card */}
          <div className="rounded-lg border border-border bg-slate-950 p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-white/5 pb-2">
              <div className="flex items-center gap-2">
                <FlaskConical className="h-4 w-4 text-accent" />
                <span className="font-mono text-xs font-bold text-ink-primary">
                  Interactive Test Sandbox
                </span>
              </div>
              <div className="flex items-center rounded border border-white/10 bg-slate-900 p-0.5 font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() => setTestMode('quick')}
                  className={cn(
                    'rounded px-2 py-0.5 transition-colors',
                    testMode === 'quick' ? 'bg-cyan-500/20 font-semibold text-cyan-300' : 'text-ink-secondary hover:text-white'
                  )}
                >
                  Quick Slider
                </button>
                <button
                  type="button"
                  onClick={() => setTestMode('raw')}
                  className={cn(
                    'rounded px-2 py-0.5 transition-colors',
                    testMode === 'raw' ? 'bg-cyan-500/20 font-semibold text-cyan-300' : 'text-ink-secondary hover:text-white'
                  )}
                >
                  JSON Payload
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <Label className="text-xs text-ink-secondary">
                  Target Tool Action
                </Label>
                <Select value={testToolAction} onValueChange={setTestToolAction}>
                  <SelectTrigger className="mt-1 h-8 border-white/10 bg-slate-900 font-mono text-xs text-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="border-border bg-slate-900 text-white">
                    {allTools.map((t) => (
                      <SelectItem key={t.name} value={t.name}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {testMode === 'quick' ? (
                <div className="space-y-1.5">
                  <div className="flex justify-between font-mono text-xs text-ink-secondary">
                    {sliderParam ? (
                      <>
                        <span>
                          {sliderParam}:
                        </span>
                        <span className="font-semibold text-white">
                          {testAmount.toLocaleString()}
                        </span>
                      </>
                    ) : (
                      <span className="font-semibold text-white">No numeric parameters</span>
                    )}
                  </div>
                  {sliderParam && (
                    <>
                      <input
                        type="range"
                        min={1}
                        max={100000}
                        step={50}
                        value={testAmount}
                        onChange={(e) => setTestAmount(Number(e.target.value))}
                        className="w-full accent-cyan-400"
                      />
                      <div className="flex justify-between text-xs text-ink-secondary/70">
                        <span>0</span>
                        <span>{testAmount.toLocaleString()}</span>
                        <span>100,000</span>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div>
                  <Label className="font-mono text-[11px] uppercase text-ink-secondary">Arguments JSON</Label>
                  <textarea
                    value={testParamsJson}
                    onChange={(e) => setTestParamsJson(e.target.value)}
                    className="mt-1 h-20 w-full rounded border border-white/10 bg-slate-900 p-2 font-mono text-xs text-white focus:outline-none"
                  />
                </div>
              )}

              <Button
                size="sm"
                onClick={handleRunSandbox}
                disabled={testEvaluating}
                className="w-full h-8 border border-accent/40 bg-accent/20 font-mono text-xs font-semibold text-accent hover:bg-accent/30"
              >
                <Play className="mr-1.5 h-3.5 w-3.5 fill-current" />
                {testEvaluating ? 'Evaluating in Go Gateway OPA...' : 'Evaluate Against OPA Engine'}
              </Button>
            </div>

            {/* Decision Outcome Card */}
            {testDecision && (
              <div
                className={cn(
                  'rounded-lg border p-3 space-y-1.5',
                  testDecision.allowed
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold uppercase tracking-wider">
                    OPA Decision: {testDecision.decision}
                  </span>
                  <span className="font-mono text-[11px] uppercase opacity-75">
                    {testDecision.allowed ? 'Permitted' : 'Blocked'}
                  </span>
                </div>
                {testDecision.reasons && testDecision.reasons.length > 0 && (
                  <div className="font-mono text-xs opacity-90">
                    {testDecision.reasons.map((r, i) => (
                      <div key={i}>• {r}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Version Timeline Drawer */}
      <VersionTimelineDrawer
        open={showTimelineDrawer}
        onOpenChange={setShowTimelineDrawer}
        scope={activeScope}
        onRestoreSuccess={() => {
          loadActiveScopeManifest(activeScope);
          if (onRefresh) onRefresh();
        }}
      />

      {/* Import Guardrail Dialog */}
      <ImportDialog
        open={showImportDialog}
        onOpenChange={setShowImportDialog}
        targetScope={activeScope}
        onImportSuccess={() => {
          loadActiveScopeManifest(activeScope);
          if (onRefresh) onRefresh();
        }}
      />

      {/* Export YAML Modal */}
      <Dialog open={showExportModal} onOpenChange={setShowExportModal}>
        <DialogContent className="max-w-2xl border-border bg-surface text-ink-primary">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm text-ink-primary">
              Export Guardrail Manifest ({activeScope})
            </DialogTitle>
          </DialogHeader>
          <div className="py-2">
            <ManifestPreview
              content={yamlContent}
              language="yaml"
              filename={`guardrail-${activeScope}.yaml`}
            />
          </div>
        </DialogContent>
      </Dialog>

      {/* Diff vs Live Modal */}
      <Dialog open={showDiffModal} onOpenChange={setShowDiffModal}>
        <DialogContent className="max-w-3xl border-border bg-slate-950 text-white">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm text-white">
              Diff: Editor vs Active Live Gateway ({activeScope})
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 py-2">
            <div>
              <span className="font-mono text-xs font-semibold text-amber-400 block mb-1">
                Active Live Version
              </span>
              <pre className="h-96 overflow-auto rounded border border-white/10 bg-slate-900 p-2.5 text-xs text-ink-secondary">
                {liveYaml}
              </pre>
            </div>
            <div>
              <span className="font-mono text-xs font-semibold text-emerald-400 block mb-1">
                Proposed Local Changes
              </span>
              <pre className="h-96 overflow-auto rounded border border-white/10 bg-slate-900 p-2.5 font-mono text-[11px] text-emerald-300">
                {yamlContent}
              </pre>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

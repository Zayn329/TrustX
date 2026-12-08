import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  HelpCircle,
  Loader2,
  Terminal,
  XCircle
} from 'lucide-react';
import type { SandboxExecutionResult } from '../../../oracle/sandboxRunner';

interface OracleVerificationBadgeProps {
  result?: SandboxExecutionResult | null;
  isRunning?: boolean;
  errorMessage?: string | null;
}

function getStatusPresentation(
  result?: SandboxExecutionResult | null,
  isRunning?: boolean,
  errorMessage?: string | null
) {
  if (isRunning || result?.executionStatus === 'running') {
    return {
      label: 'Running',
      pillClass: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
      Icon: Loader2,
      spin: true
    };
  }
  if (result?.executionStatus === 'queued') {
    return {
      label: 'Queued',
      pillClass: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30',
      Icon: Clock,
      spin: false
    };
  }
  if (!result && errorMessage) {
    return {
      label: 'Execution error',
      pillClass: 'bg-rose-500/10 text-rose-300 border-rose-500/30',
      Icon: AlertTriangle,
      spin: false
    };
  }
  if (!result) {
    return {
      label: 'Not yet verified',
      pillClass: 'bg-slate-700/30 text-slate-300 border-slate-600/40',
      Icon: HelpCircle,
      spin: false
    };
  }
  if (result.executionStatus === 'timed_out') {
    return {
      label: 'Timed out',
      pillClass: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
      Icon: Clock,
      spin: false
    };
  }
  if (result.executionStatus === 'error') {
    return {
      label: 'Execution error',
      pillClass: 'bg-rose-500/10 text-rose-300 border-rose-500/30',
      Icon: AlertTriangle,
      spin: false
    };
  }
  if (result.verdict === 'reproduced') {
    return {
      label: `Vulnerability reproduced (${result.coveragePercentage}%)`,
      pillClass: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
      Icon: CheckCircle2,
      spin: false
    };
  }
  if (result.verdict === 'not_reproduced') {
    return {
      label: `Vulnerability not reproduced (${result.coveragePercentage}%)`,
      pillClass: 'bg-rose-500/10 text-rose-300 border-rose-500/30',
      Icon: XCircle,
      spin: false
    };
  }
  return {
    label: 'Inconclusive',
    pillClass: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
    Icon: HelpCircle,
    spin: false
  };
}

export const OracleVerificationBadge: React.FC<OracleVerificationBadgeProps> = ({
  result,
  isRunning,
  errorMessage
}) => {
  const { label, pillClass, Icon, spin } = getStatusPresentation(result, isRunning, errorMessage);
  const displayError = errorMessage || result?.errorMessage;

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2">
          <Cpu className="w-5 h-5 text-indigo-400" />
          <span className="text-xs font-bold text-slate-200">Remote Technical Verifier</span>
        </div>
        <span className={`text-[11px] font-mono px-2.5 py-0.5 rounded border font-semibold inline-flex items-center gap-1.5 ${pillClass}`}>
          <Icon className={`w-3.5 h-3.5 ${spin ? 'animate-spin' : ''}`} />
          {label}
        </span>
      </div>

      {result && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <div className="rounded-lg bg-slate-950/70 border border-slate-800/80 p-2.5">
            <div className="text-slate-500 uppercase text-[10px]">Scenario</div>
            <div className="font-mono text-slate-200 truncate mt-0.5">{result.scenarioId || 'legacy'}</div>
          </div>
          <div className="rounded-lg bg-slate-950/70 border border-slate-800/80 p-2.5">
            <div className="text-slate-500 uppercase text-[10px]">Execution ID</div>
            <div className="font-mono text-slate-200 truncate mt-0.5">{result.executionId}</div>
          </div>
          <div className="rounded-lg bg-slate-950/70 border border-slate-800/80 p-2.5">
            <div className="text-slate-500 uppercase text-[10px]">Assertion Coverage</div>
            <div className="font-mono text-slate-200 mt-0.5">{result.coveragePercentage}%</div>
          </div>
          <div className="rounded-lg bg-slate-950/70 border border-slate-800/80 p-2.5">
            <div className="text-slate-500 uppercase text-[10px]">Executed At</div>
            <div className="font-mono text-slate-200 truncate mt-0.5">{result.executedAt}</div>
          </div>
        </div>
      )}

      {displayError && (
        <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          {displayError}
        </div>
      )}

      {result && result.logs.length > 0 && (
        <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 font-mono text-[11px] text-slate-300 space-y-1">
          <div className="flex items-center gap-1.5 text-slate-500 text-[10px] uppercase font-sans mb-1">
            <Terminal className="w-3.5 h-3.5 text-indigo-400" />
            <span>Sanitized execution log · {result.executionMode}</span>
          </div>
          {result.logs.map((log, idx) => (
            <div key={idx} className="text-slate-400 leading-tight break-all">
              {log}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

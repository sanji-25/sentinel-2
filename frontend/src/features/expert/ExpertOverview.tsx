import React, { useState, useEffect, useCallback } from 'react';
import { MetricCard } from '../../components/common/MetricCard';
import { DecisionBadge } from '../../components/common/DecisionBadge';
import { Activity, Gauge, GitBranch, Crosshair, Lock, RefreshCw } from 'lucide-react';
import { ActionEvent, InterventionWindowStage, PendingInterventionRecord, Session } from '@sentinel/shared';
import { useNavigation } from '../../stores/navigationContext';
import { AgentConnectionStatus } from '../../components/common/AgentConnectionStatus';
import { sessionsApi } from '../../api/sessions.api';
import { actionsApi } from '../../api/actions.api';
import { interventionsApi } from '../../api/interventions.api';
import { apiClient } from '../../api/client';

const BASE_INTERVENTION_STAGES: { stage: InterventionWindowStage; label: string; optimal?: boolean }[] = [
  { stage: 'TOO_EARLY', label: '1. Too Early' },
  { stage: 'MONITOR', label: '2. Monitor' },
  { stage: 'WARNING', label: '3. Warning' },
  { stage: 'OPTIMAL_INTERVENTION_WINDOW', label: '4. Optimal Window', optimal: true },
  { stage: 'CONFIRM', label: '5. Confirm' },
  { stage: 'TOO_LATE', label: '6. Too Late' }
];

export const ExpertOverview: React.FC = () => {
  const { setActiveTab } = useNavigation();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [actions, setActions] = useState<ActionEvent[]>([]);
  const [pendingInterventions, setPendingInterventions] = useState<PendingInterventionRecord[]>([]);
  const [modelName, setModelName] = useState<string>('gemini-3.8-flash');
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const loadTelemetry = useCallback(async () => {
    setIsLoading(true);
    try {
      const [sessionsData, actionsData, pendingData, statusData] = await Promise.all([
        sessionsApi.list(),
        actionsApi.list(),
        interventionsApi.listPending(),
        apiClient.get<{ modelName?: string; data?: { modelName?: string } }>('/v1/live-agent/status').catch(() => null)
      ]);
      setSessions(sessionsData);
      setActions(actionsData);
      setPendingInterventions(pendingData);
      const resolvedModel = statusData?.modelName || statusData?.data?.modelName;
      if (resolvedModel) setModelName(resolvedModel);
    } catch {
      // Preserve clean fallback telemetry when backend is offline
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTelemetry();
  }, [loadTelemetry]);

  // Select highest-risk active or latest session for live vector telemetry
  const focusSession = [...sessions].sort((a, b) => (b.currentRisk || 0) - (a.currentRisk || 0))[0];
  const peakRisk = focusSession?.currentRisk ?? 0;
  const deviation = focusSession?.trajectoryDeviation ?? 0;
  const riskDelta = focusSession?.riskDelta ?? 0;
  const riskAcceleration = focusSession?.riskAcceleration ?? 'STABLE';
  const riskVelocity = focusSession?.riskVelocity ?? 'LOW';
  const hasUnauthorized = actions.some((a) => a.authorization === 'UNAUTHORIZED');

  const resolveActiveStage = (): InterventionWindowStage => {
    const win = String(focusSession?.metadata?.interventionWindow || '');
    if (win === 'TOO_LATE' || peakRisk >= 86) return 'TOO_LATE';
    if (pendingInterventions.length > 0) return 'CONFIRM';
    if (win === 'OPTIMAL_WINDOW' || (peakRisk >= 50 && peakRisk <= 85)) return 'OPTIMAL_INTERVENTION_WINDOW';
    if (peakRisk >= 40) return 'WARNING';
    if (peakRisk >= 20) return 'MONITOR';
    return 'TOO_EARLY';
  };

  const activeStage = resolveActiveStage();

  const resolveActionDecision = (event: ActionEvent): 'ALLOW' | 'MONITOR' | 'WARNING' | 'CONFIRM' | 'BLOCK' => {
    const stored = (event.metadata?.decision as { action?: string } | undefined)?.action;
    if (stored === 'WARN') return 'WARNING';
    if (stored && ['ALLOW', 'MONITOR', 'WARNING', 'CONFIRM', 'BLOCK'].includes(stored)) {
      return stored as 'ALLOW' | 'MONITOR' | 'WARNING' | 'CONFIRM' | 'BLOCK';
    }
    if ((event.action === 'PRIVILEGE_ESCALATION' || event.action === 'DELETE') && event.authorization !== 'AUTHORIZED') {
      return 'BLOCK';
    }
    if (event.authorization !== 'AUTHORIZED') {
      return event.reversibility === 'REVERSIBLE' ? 'CONFIRM' : 'BLOCK';
    }
    if (event.sensitivity === 'HIGH' || event.sensitivity === 'CRITICAL') return 'WARNING';
    if (event.sensitivity === 'MEDIUM') return 'MONITOR';
    return 'ALLOW';
  };

  return (
    <div className="space-y-6">
      {/* AI Agent Connection Indicator */}
      <AgentConnectionStatus />

      {/* Top Banner: Technical Telemetry */}
      <div className="card-tactile p-6 bg-surface-primary dark:bg-surface-primary border-slate-200 dark:border-slate-800">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wider text-blue-600 dark:text-blue-400 font-bold">
                Sentinel Runtime Control Plane // Expert View
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 mt-1">
              Active Intervention Intelligence Engine
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
              Observing real-time behavioral vectors, trajectory deviations, and irreversible transition boundaries.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={loadTelemetry}
              disabled={isLoading}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-surface-primary hover:bg-surface-100 dark:hover:bg-surface-800 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
              title="Refresh telemetry"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={() => setActiveTab('interventions')}
              className="px-3.5 py-1.5 rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 text-xs font-semibold shadow-tactile-subtle hover:bg-slate-800 dark:hover:bg-white transition-all cursor-pointer"
            >
              Open Interventions Console →
            </button>
            <div className="px-3 py-1.5 rounded-xl bg-surface-100 dark:bg-surface-800 text-xs font-mono text-slate-600 dark:text-slate-300">
              Active Model: <span className="text-blue-600 dark:text-blue-400 font-semibold">{modelName}</span>
            </div>
          </div>
        </div>

        {/* Central Innovation: The Intervention Window Bar */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span className="text-xs font-bold tracking-wider text-slate-700 dark:text-slate-300 uppercase flex items-center gap-2">
              <Crosshair className="w-4 h-4 text-orange-500" />
              Intervention Window Assessment
            </span>
            <span className="text-xs font-mono text-orange-600 dark:text-orange-400 font-semibold">
              Current Vector: {activeStage}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
            {BASE_INTERVENTION_STAGES.map((s) => {
              const isActive = s.stage === activeStage;
              return (
                <div
                  key={s.stage}
                  className={`p-2.5 rounded-xl text-center border text-xs font-medium transition-all ${
                    isActive
                      ? 'bg-orange-500 text-white border-orange-600 shadow-md font-bold'
                      : 'bg-surface-100 dark:bg-surface-800/60 text-slate-500 dark:text-slate-400 border-slate-200/60 dark:border-slate-800'
                  }`}
                >
                  <div>{s.label}</div>
                  {s.optimal && (
                    <div className="text-[10px] uppercase font-bold tracking-tight opacity-90 mt-0.5">
                      Sweet Spot
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex justify-between items-center text-[11px] text-slate-400 mt-2 px-1">
            <span>Too Early = Workflow Disruption</span>
            <span className="text-orange-600 dark:text-orange-400 font-medium">Optimal = Prevent Harm</span>
            <span>Too Late = Irreversible Damage</span>
          </div>
        </div>
      </div>

      {/* Technical Telemetry Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          title="Overall Risk Score"
          value={`${peakRisk} / 100`}
          subtitle={
            peakRisk >= 70
              ? 'Tier: High Risk'
              : peakRisk >= 35
              ? 'Tier: Elevated'
              : 'Tier: Normal'
          }
          icon={<Gauge className="w-4 h-4 text-amber-500" />}
          hint="Peak cumulative session score"
        />
        <MetricCard
          title="Trajectory Deviation"
          value={`${deviation}%`}
          subtitle={
            deviation >= 60
              ? 'Baseline drift: Severe'
              : deviation >= 30
              ? 'Baseline drift: Moderate'
              : 'Baseline drift: Minimal'
          }
          icon={<GitBranch className="w-4 h-4 text-orange-500" />}
          hint="Behavior divergence from known priors"
        />
        <MetricCard
          title="Risk Acceleration"
          value={`${riskDelta >= 0 ? '+' : ''}${riskDelta} Δ`}
          subtitle={`Velocity: ${riskVelocity} (${riskAcceleration})`}
          icon={<Activity className="w-4 h-4 text-rose-500" />}
          hint="Rate of score climb per step"
        />
        <MetricCard
          title="Scope Constraint"
          value={hasUnauthorized ? 'Violated' : 'Compliant'}
          subtitle={
            hasUnauthorized
              ? `${actions.filter((a) => a.authorization === 'UNAUTHORIZED').length} out-of-scope attempt(s)`
              : 'All actions within granted scopes'
          }
          icon={<Lock className={`w-4 h-4 ${hasUnauthorized ? 'text-red-500' : 'text-emerald-500'}`} />}
          hint={focusSession ? `Session: ${focusSession.id}` : 'No active sessions recorded'}
        />
      </div>

      {/* Technical Audit Event Stream */}
      <div className="card-tactile p-5">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Runtime Action Interception Stream
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Low-level event classification, scope checks, and Sentinel enforcement records
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Stream Buffer: {actions.length} event{actions.length === 1 ? '' : 's'}
          </span>
        </div>

        {actions.length === 0 ? (
          <div className="py-10 text-center space-y-2 text-xs text-slate-500 dark:text-slate-400">
            <p className="font-semibold text-slate-700 dark:text-slate-300">No intercepted actions yet</p>
            <p>Run a session in Live Agent or Scenario Lab to populate live interception telemetry.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {actions.slice(0, 8).map((act, idx) => {
              const decision = resolveActionDecision(act);
              const riskScore = Number(act.metadata?.risk ?? 0);
              return (
                <div key={act.eventId || idx} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <DecisionBadge decision={decision} />
                      <span className="font-mono text-slate-900 dark:text-slate-100 font-semibold">
                        {act.action} :: {act.resource}
                      </span>
                      <span className="text-slate-400 font-mono text-[11px]">[{act.eventId.slice(0, 12)}]</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 truncate">
                      Agent: <span className="font-mono text-slate-700 dark:text-slate-300">{act.agentId}</span> | Scope: <span className="font-mono text-sky-600 dark:text-sky-400">{act.scope}</span> (Reversibility: {act.reversibility})
                    </p>
                  </div>
                  <div className="flex items-center gap-4 text-right shrink-0">
                    <div>
                      <div className={`font-mono font-bold ${
                        riskScore >= 70
                          ? 'text-rose-600 dark:text-rose-400'
                          : riskScore >= 40
                          ? 'text-orange-600 dark:text-orange-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}>
                        Risk: {String(riskScore).padStart(2, '0')}/100
                      </div>
                      <div className="text-[11px] text-slate-400">Intervention: {decision}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

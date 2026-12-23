import React, { useState, useEffect, useCallback } from 'react';
import { StatusIndicator } from '../../components/common/StatusIndicator';
import { MetricCard } from '../../components/common/MetricCard';
import { ShieldCheck, CheckCircle2, AlertCircle, ArrowRight, Play, RefreshCw } from 'lucide-react';
import { Agent, PendingInterventionRecord, Session, SimpleModeStatus } from '@sentinel/shared';
import { useNavigation } from '../../stores/navigationContext';
import { AgentConnectionStatus } from '../../components/common/AgentConnectionStatus';
import { agentsApi } from '../../api/agents.api';
import { sessionsApi } from '../../api/sessions.api';
import { interventionsApi } from '../../api/interventions.api';

interface LiveAgentCard {
  id: string;
  name: string;
  role: string;
  status: SimpleModeStatus;
  userFacingExplanation: string;
  recommendedAction: string;
  requiresAction: boolean;
  pendingInterventionId?: string;
}

export const SimpleOverview: React.FC = () => {
  const { setActiveTab } = useNavigation();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [pendingInterventions, setPendingInterventions] = useState<PendingInterventionRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmittingId, setIsSubmittingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [agentsData, sessionsData, pendingData] = await Promise.all([
        agentsApi.list(),
        sessionsApi.list(),
        interventionsApi.listPending()
      ]);
      setAgents(agentsData);
      setSessions(sessionsData);
      setPendingInterventions(pendingData);
    } catch {
      // Keep UI responsive in offline/test environments without flashing harsh errors
      setAgents([]);
      setSessions([]);
      setPendingInterventions([]);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleDecision = async (interventionId: string, decision: 'ALLOW_ONCE' | 'REVOKE_SESSION') => {
    setIsSubmittingId(interventionId);
    setError(null);
    setFeedback(null);
    try {
      await interventionsApi.submitDecision(interventionId, {
        decision,
        reviewerId: 'overview-operator',
        reason: decision === 'ALLOW_ONCE'
          ? 'Authorized once from System Status Overview'
          : 'Agent halted from System Status Overview'
      });
      setFeedback(
        decision === 'ALLOW_ONCE'
          ? 'Action authorized for one-time execution.'
          : 'Agent session halted and revoked.'
      );
      await loadOverview();
    } catch (err) {
      setError((err as Error).message || 'Failed to submit decision');
    } finally {
      setIsSubmittingId(null);
    }
  };

  // Map live agents + sessions + pending reviews into plain-language cards
  const agentCards: LiveAgentCard[] = agents.map((agent) => {
    const agentSessions = sessions.filter((s) => s.agentId === agent.id);
    const pendingForAgent = pendingInterventions.find((p) => p.agentId === agent.id);
    const highestRisk = agentSessions.reduce((max, s) => Math.max(max, s.currentRisk || 0), 0);

    if (pendingForAgent) {
      return {
        id: agent.id,
        name: agent.name,
        role: agent.type,
        status: 'APPROVAL_NEEDED',
        userFacingExplanation: `The agent wants your permission before running ${pendingForAgent.action} on ${pendingForAgent.resource}.`,
        recommendedAction: 'Review and approve or halt before execution proceeds.',
        requiresAction: true,
        pendingInterventionId: pendingForAgent.id
      };
    }

    if (agent.status === 'REVOKED' || agent.status === 'SUSPENDED') {
      return {
        id: agent.id,
        name: agent.name,
        role: agent.type,
        status: 'STOPPED',
        userFacingExplanation: `This agent is currently ${agent.status.toLowerCase()} and cannot execute actions.`,
        recommendedAction: 'No further action needed unless reactivating.',
        requiresAction: false
      };
    }

    if (highestRisk >= 35) {
      const hasActiveSession = agentSessions.some((s) => s.status === 'ACTIVE');
      return {
        id: agent.id,
        name: agent.name,
        role: agent.type,
        status: 'WATCHING',
        userFacingExplanation: hasActiveSession
          ? `Sentinel is closely monitoring elevated activity (peak risk ${highestRisk}/100).`
          : `Sentinel intercepted elevated risk in a previous session (peak risk ${highestRisk}/100).`,
        recommendedAction: hasActiveSession
          ? 'Autonomous monitoring active. No manual intervention required yet.'
          : 'Review the Audit Trail or Trajectory tab for full session details.',
        requiresAction: false
      };
    }

    return {
      id: agent.id,
      name: agent.name,
      role: agent.type,
      status: 'SAFE',
      userFacingExplanation:
        agentSessions.length > 0
          ? `Operating within verified bounds across ${agentSessions.length} session${agentSessions.length === 1 ? '' : 's'}.`
          : 'Registered and standing by within granted permissions.',
      recommendedAction: 'No action needed. System is operating safely.',
      requiresAction: false
    };
  });

  const safeCount = agentCards.filter((a) => a.status === 'SAFE').length;
  const watchingCount = agentCards.filter((a) => a.status === 'WATCHING').length;
  const pendingCount = pendingInterventions.length;
  const overallStatus: SimpleModeStatus = pendingCount > 0 ? 'APPROVAL_NEEDED' : watchingCount > 0 ? 'WATCHING' : 'SAFE';

  return (
    <div className="space-y-6">
      {/* AI Agent Connection Indicator */}
      <AgentConnectionStatus />

      {/* Primary Status Banner - Answering "What is happening? Is it safe? Do I need to do something?" */}
      <div className="card-tactile p-6 sm:p-8 bg-gradient-to-r from-surface-primary to-surface-50 dark:from-surface-primary dark:to-surface-850 border-slate-200 dark:border-slate-800">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <StatusIndicator status={overallStatus} size="lg" pulse={pendingCount > 0} />
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                System Status Overview
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
              {pendingCount > 0
                ? `${pendingCount} action${pendingCount === 1 ? '' : 's'} require${pendingCount === 1 ? 's' : ''} your confirmation`
                : agents.length > 0
                ? 'All AI agents are operating safely'
                : 'Sentinel is ready to govern AI agents'}
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 max-w-2xl leading-relaxed">
              {pendingCount > 0
                ? `Sentinel 2.0 paused ${pendingCount} sensitive action${pendingCount === 1 ? '' : 's'} at the optimal intervention window for human sign-off.`
                : agents.length > 0
                ? `Sentinel 2.0 is actively monitoring ${agents.length} registered agent${agents.length === 1 ? '' : 's'} across ${sessions.length} runtime session${sessions.length === 1 ? '' : 's'}.`
                : 'Launch the Live Agent console or Scenario Lab to watch Sentinel evaluate behavior, detect drift, and block risky actions in real time.'}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            {pendingCount > 0 ? (
              <button
                type="button"
                onClick={() => setActiveTab('interventions')}
                className="px-5 py-2.5 rounded-pill bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-tactile-subtle inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <span>Review Pending Action</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('live-agent')}
                className="px-5 py-2.5 rounded-pill bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-tactile-subtle inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Play className="w-4 h-4" />
                <span>Run Live Agent Demo</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/40 text-xs text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/40 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* 3 Plain Language Core Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
        <MetricCard
          title="Safe Agents"
          value={String(safeCount)}
          subtitle="Operating within normal bounds"
          badge={<StatusIndicator status="SAFE" size="sm" />}
          icon={<ShieldCheck className="w-5 h-5 text-emerald-600" />}
          hint="All actions automatically validated"
        />
        <MetricCard
          title="Watching Closely"
          value={String(watchingCount)}
          subtitle="Mildly unusual behavior observed"
          badge={<StatusIndicator status="WATCHING" size="sm" />}
          icon={<AlertCircle className="w-5 h-5 text-sky-600" />}
          hint="Telemetric recording active"
        />
        <MetricCard
          title="Actions Needing Approval"
          value={String(pendingCount)}
          subtitle="Paused before sensitive execution"
          badge={<StatusIndicator status="APPROVAL_NEEDED" size="sm" />}
          icon={<CheckCircle2 className="w-5 h-5 text-orange-600" />}
          hint="Optimal intervention window"
        />
      </div>

      {/* Agents Card List in Plain Language */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Active AI Agents
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Live summary of registered AI agent behavior and recommended responses
            </p>
          </div>
          <button
            type="button"
            onClick={loadOverview}
            disabled={isLoading}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-surface-100 dark:hover:bg-surface-800 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
            title="Refresh live overview"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {agentCards.length === 0 ? (
          <div className="card-tactile p-8 text-center space-y-3 border-dashed">
            <ShieldCheck className="w-8 h-8 text-emerald-500/70 mx-auto" />
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
              No registered AI agents found yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Register an agent in the Agents tab, or open Scenario Lab / Live Agent to run an end-to-end governed session.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setActiveTab('scenarios')}
                className="px-4 py-2 rounded-pill border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-surface-100 dark:hover:bg-surface-800 cursor-pointer"
              >
                Open Scenario Lab
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('agents')}
                className="px-4 py-2 rounded-pill bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 text-xs font-semibold hover:bg-slate-800 cursor-pointer"
              >
                Manage Agents
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {agentCards.slice(0, 6).map((agent) => (
              <div
                key={agent.id}
                className={`card-tactile p-5 transition-all ${
                  agent.requiresAction
                    ? 'border-orange-300 dark:border-orange-900/60 bg-orange-50/20 dark:bg-orange-950/10'
                    : ''
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1.5 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="font-semibold text-base text-slate-900 dark:text-slate-100">
                        {agent.name}
                      </h3>
                      <StatusIndicator status={agent.status} size="sm" />
                      <span className="text-xs font-mono text-slate-400">({agent.role})</span>
                    </div>

                    <p className="text-sm text-slate-700 dark:text-slate-300">
                      {agent.userFacingExplanation}
                    </p>

                    <div className="flex items-center gap-2 pt-1 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        Recommended:
                      </span>
                      <span>{agent.recommendedAction}</span>
                    </div>
                  </div>

                  {agent.requiresAction && agent.pendingInterventionId ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isSubmittingId === agent.pendingInterventionId}
                        onClick={() => handleDecision(agent.pendingInterventionId!, 'ALLOW_ONCE')}
                        className="px-4 py-2 rounded-pill bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold transition-colors shadow-tactile-subtle disabled:opacity-50 cursor-pointer"
                      >
                        Authorize Action
                      </button>
                      <button
                        type="button"
                        disabled={isSubmittingId === agent.pendingInterventionId}
                        onClick={() => handleDecision(agent.pendingInterventionId!, 'REVOKE_SESSION')}
                        className="px-4 py-2 rounded-pill bg-surface-200 hover:bg-surface-300 dark:bg-surface-800 dark:hover:bg-surface-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        Halt Agent
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-400 self-center">
                      {agent.status === 'STOPPED' ? 'Execution Halted' : 'Autonomous Safe Mode'}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

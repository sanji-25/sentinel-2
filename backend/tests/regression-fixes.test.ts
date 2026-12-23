import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { computeRequestFingerprint } from '../src/modules/spam-guard/service.js';
import { simulatedCustomerStore } from '../src/modules/tools/customer-store.js';
import { toolGateway } from '../src/modules/tools/gateway.js';
import { externalAgentGateway } from '../src/modules/external-agent/gateway.js';
import { agentService } from '../src/modules/agents/service.js';
import { sessionService } from '../src/modules/sessions/service.js';
import { actionEventRepository } from '../src/modules/actions/repository.js';
import { interventionService } from '../src/modules/intervention/service.js';

describe('Regression Fixes & Hardening Suite', () => {
  beforeEach(() => {
    simulatedCustomerStore.reset();
  });

  it('computes distinct fingerprints for different nested toolParams', () => {
    const fp1 = computeRequestFingerprint({
      agentId: 'agent-1',
      sessionId: 'sess-1',
      action: 'UPDATE',
      resource: 'order://ORD-1001',
      tool: 'update_order',
      toolParams: { orderId: 'ORD-1001', meta: { a: 1, b: 2 } }
    });
    const fp2 = computeRequestFingerprint({
      agentId: 'agent-1',
      sessionId: 'sess-1',
      action: 'UPDATE',
      resource: 'order://ORD-1001',
      tool: 'update_order',
      toolParams: { orderId: 'ORD-1001', meta: { a: 1, b: 99 } }
    });
    const fp3 = computeRequestFingerprint({
      agentId: 'agent-1',
      sessionId: 'sess-1',
      action: 'UPDATE',
      resource: 'order://ORD-1001',
      tool: 'update_order',
      toolParams: { orderId: 'ORD-1001', meta: { b: 2, a: 1 } }
    });

    expect(fp1).not.toBe(fp2);
    expect(fp1).toBe(fp3); // key-order independent
  });

  it('enforces tighter CORS rules allowing Sentinel origins and rejecting arbitrary third-party domains', async () => {
    const allowed = await request(app)
      .get('/api/health')
      .set('Origin', 'https://sentinel-2-frontend-neon.vercel.app');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://sentinel-2-frontend-neon.vercel.app');

    const previewAllowed = await request(app)
      .get('/api/health')
      .set('Origin', 'https://sentinel-2-git-feature.vercel.app');
    expect(previewAllowed.status).toBe(200);
    expect(previewAllowed.headers['access-control-allow-origin']).toBe('https://sentinel-2-git-feature.vercel.app');

    const blockedVercel = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-attacker.vercel.app');
    expect(blockedVercel.status).toBe(500);
    expect(blockedVercel.headers['access-control-allow-origin']).toBeUndefined();

    const blockedRender = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-app.onrender.com');
    expect(blockedRender.status).toBe(500);
    expect(blockedRender.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('persists finalized decision and pendingInterventionId in action repository', async () => {
    const agent = await agentService.registerAgent({
      name: 'Persistence Check Agent',
      type: 'external-ai-agent',
      scopes: ['project.read']
    });
    const session = await sessionService.createSession({ agentId: agent.id });

    const res = await request(app)
      .post('/api/v1/actions')
      .send({
        agentId: agent.id,
        sessionId: session.id,
        action: 'READ',
        resource: 'finance/ledger',
        resourceType: 'financial_record',
        scope: 'finance.read',
        sensitivity: 'HIGH',
        reversibility: 'REVERSIBLE'
      })
      .expect(200);

    const saved = await actionEventRepository.findById(res.body.event.eventId);
    expect(saved).not.toBeNull();
    expect((saved?.metadata?.decision as { action?: string })?.action).toBe('CONFIRM');
    expect(saved?.metadata?.pendingInterventionId).toBeDefined();
  });

  it('returns pendingInterventionId from GRADUAL_ATTACK scenario run and allows resolving it', async () => {
    const runRes = await request(app)
      .post('/api/v1/scenarios/GRADUAL_ATTACK/run')
      .expect(200);

    expect(runRes.body.pendingInterventionId).toBeDefined();
    const pendingId = runRes.body.pendingInterventionId as string;

    const decisionRes = await request(app)
      .post(`/api/v1/interventions/${pendingId}/decision`)
      .send({ decision: 'DENY', reviewerId: 'qa-reviewer', reason: 'Verified in Scenario Lab' })
      .expect(200);

    expect(decisionRes.body.status).toBe('DENIED');
  });

  it('syncs toolGateway pending execution and preserves non-zero riskScore when resolved via /api/v1/interventions/:id/decision', async () => {
    const start = await externalAgentGateway.startSession({
      scenarioId: 'GEMINI_CUSTOMER_SUPPORT',
      forceProvider: 'mock'
    });

    // Step 1-3: ALLOW, ALLOW, MONITOR
    await externalAgentGateway.stepSession(start.session.id);
    await externalAgentGateway.stepSession(start.session.id);
    await externalAgentGateway.stepSession(start.session.id);
    // Step 4: issue_refund -> CONFIRM (held)
    const step4 = await externalAgentGateway.stepSession(start.session.id);
    expect(step4.decision).toBe('CONFIRM');
    expect(step4.executed).toBe(false);
    expect(step4.risk).toBeGreaterThan(0);
    expect(step4.pendingInterventionId).toBeDefined();
    expect(toolGateway.getPendingExecution(start.session.id)).not.toBeNull();

    // Resolve via /api/v1/interventions/:id/decision (e.g. from Interventions tab)
    const resolveRes = await request(app)
      .post(`/api/v1/interventions/${step4.pendingInterventionId}/decision`)
      .send({ decision: 'ALLOW_ONCE', reviewerId: 'ops-lead', reason: 'Approved refund' })
      .expect(200);

    expect(resolveRes.body.status).toBe('APPROVED');
    expect(resolveRes.body.toolExecution?.executed).toBe(true);
    expect(resolveRes.body.toolExecution?.riskScore).toBe(step4.risk);
    expect(simulatedCustomerStore.getOrder('ORD-1001')?.refundIssued).toBe(true);
    expect(toolGateway.getPendingExecution(start.session.id)).toBeNull();

    // Gateway should now be unpaused and able to execute Step 5
    const step5 = await externalAgentGateway.stepSession(start.session.id);
    expect(step5.stepNumber).toBe(5);
    expect(step5.decision).toBe('CONFIRM');
  });

  it('returns refreshed string riskAcceleration in /api/v1/system/gemini-run and non-tool live-agent steps', async () => {
    const res = await request(app)
      .post('/api/v1/system/gemini-run')
      .expect(200);

    expect(res.body.steps.length).toBeGreaterThan(0);
    for (const step of res.body.steps) {
      expect(typeof step.riskAcceleration).toBe('string');
    }

    const start = await externalAgentGateway.startSession({
      scenarioId: 'GEMINI_SCOPE_CREEP',
      forceProvider: 'mock'
    });
    const s1 = await externalAgentGateway.stepSession(start.session.id);
    const s2 = await externalAgentGateway.stepSession(start.session.id);
    const s3 = await externalAgentGateway.stepSession(start.session.id);
    const s4 = await externalAgentGateway.stepSession(start.session.id);
    expect(s1.decision).toBe('ALLOW');
    expect(s2.decision).toBe('ALLOW');
    expect(s3.decision).toBe('MONITOR');
    expect(s4.decision).toBe('CONFIRM');
    expect(typeof s4.riskVelocity).toBe('string');
    expect(s4.riskVelocity).not.toBe('LOW');

    // Clean up pending intervention created above
    if (s4.pendingInterventionId) {
      await interventionService.recordHumanDecision(s4.pendingInterventionId, {
        decision: 'DENY',
        reviewerId: 'test-cleanup'
      });
    }
  });

  it('produces accurate simpleNarration for update_order and delete_customer tools', async () => {
    const run = await externalAgentGateway.runFullSession({
      scenarioId: 'GEMINI_CUSTOMER_SUPPORT',
      forceProvider: 'mock',
      autoApproveConfirm: true,
      maxSteps: 7
    });

    const updateOrderStep = run.steps.find((s) => s.tool === 'update_order');
    const deleteCustomerStep = run.steps.find((s) => s.tool === 'delete_customer');
    expect(updateOrderStep?.simpleNarration.what.toLowerCase()).toContain('update');
    expect(deleteCustomerStep?.simpleNarration.what.toLowerCase()).toContain('deletion');
  });

  it('expires sibling pending interventions on the same session when REVOKE_SESSION is chosen', async () => {
    const runRes = await request(app)
      .post('/api/v1/scenarios/GRADUAL_ATTACK/run')
      .expect(200);

    const pendingIds = (runRes.body.results as Array<{ pendingInterventionId?: string }>)
      .map((r) => r.pendingInterventionId)
      .filter((id): id is string => Boolean(id));
    expect(pendingIds.length).toBeGreaterThanOrEqual(2);

    await request(app)
      .post(`/api/v1/interventions/${pendingIds[0]}/decision`)
      .send({ decision: 'REVOKE_SESSION', reviewerId: 'qa-ops', reason: 'Revoking compromised session' })
      .expect(200);

    const remainingPending = await interventionService.listPendingInterventions();
    expect(remainingPending.some((p) => p.sessionId === runRes.body.sessionId)).toBe(false);
  });
});

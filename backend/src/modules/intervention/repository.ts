import fs from 'fs';
import path from 'path';
import { PendingInterventionRecord } from '@sentinel/shared';
import { supabaseClient } from '../../database/client.js';
import { getLocalDataDir } from '../../database/localStore.js';
import { config } from '../../config/index.js';

export interface InterventionRepository {
  create(record: PendingInterventionRecord): Promise<PendingInterventionRecord>;
  findById(id: string): Promise<PendingInterventionRecord | null>;
  findBySessionId(sessionId: string): Promise<PendingInterventionRecord[]>;
  findLatestBySessionId(sessionId: string): Promise<PendingInterventionRecord | null>;
  findPending(): Promise<PendingInterventionRecord[]>;
  findAll(): Promise<PendingInterventionRecord[]>;
  update(record: PendingInterventionRecord): Promise<PendingInterventionRecord>;
  clear?(): Promise<void>;
}

/**
 * In-Memory Intervention Repository for isolated tests
 */
export class InMemoryInterventionRepository implements InterventionRepository {
  private records: Map<string, PendingInterventionRecord> = new Map();

  async create(record: PendingInterventionRecord): Promise<PendingInterventionRecord> {
    this.records.set(record.id, { ...record });
    return { ...record };
  }

  async findById(id: string): Promise<PendingInterventionRecord | null> {
    const item = this.records.get(id);
    return item ? { ...item } : null;
  }

  async findBySessionId(sessionId: string): Promise<PendingInterventionRecord[]> {
    return Array.from(this.records.values())
      .filter((r: PendingInterventionRecord) => r.sessionId === sessionId)
      .sort((a: PendingInterventionRecord, b: PendingInterventionRecord) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  }

  async findLatestBySessionId(sessionId: string): Promise<PendingInterventionRecord | null> {
    const list = await this.findBySessionId(sessionId);
    return list.length > 0 ? list[0] : null;
  }

  async findPending(): Promise<PendingInterventionRecord[]> {
    return Array.from(this.records.values())
      .filter((r: PendingInterventionRecord) => r.status === 'PENDING')
      .sort((a: PendingInterventionRecord, b: PendingInterventionRecord) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  }

  async findAll(): Promise<PendingInterventionRecord[]> {
    return Array.from(this.records.values()).sort(
      (a: PendingInterventionRecord, b: PendingInterventionRecord) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async update(record: PendingInterventionRecord): Promise<PendingInterventionRecord> {
    this.records.set(record.id, { ...record });
    return { ...record };
  }

  async clear(): Promise<void> {
    this.records.clear();
  }
}

/**
 * Persistent Intervention Repository with Local Disk Fallback & Supabase
 */
export class PersistentInterventionRepository implements InterventionRepository {
  private filePath: string;
  private records: Map<string, PendingInterventionRecord> = new Map();

  constructor() {
    const dataDir = getLocalDataDir();
    this.filePath = path.join(dataDir, 'sentinel-interventions.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const list: PendingInterventionRecord[] = JSON.parse(raw);
        this.records = new Map(list.map((r) => [r.id, r]));
      }
    } catch {
      this.records = new Map();
    }
  }

  private saveToDisk(): void {
    try {
      const list = Array.from(this.records.values());
      fs.writeFileSync(this.filePath, JSON.stringify(list, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[PersistentInterventionRepository] Failed to write to disk:', (err as Error).message);
    }
  }

  private mapRowToRecord(row: any): PendingInterventionRecord {
    const metadata = row.metadata || {};
    return {
      id: row.id,
      sessionId: row.session_id,
      actionEventId: row.action_event_id,
      agentId: metadata.agentId || '',
      agentName: metadata.agentName || 'Unknown Agent',
      action: metadata.action || 'READ',
      resource: metadata.resource || '',
      resourceType: metadata.resourceType || 'resource',
      scope: metadata.scope || '',
      sensitivity: metadata.sensitivity || 'LOW',
      reversibility: metadata.reversibility || 'REVERSIBLE',
      currentRisk: Number(row.current_risk) || 0,
      trajectoryDeviation: Number(metadata.trajectoryDeviation) || 0,
      riskAcceleration: metadata.riskAcceleration || 'STABLE',
      predictedRisk: Number(row.predicted_risk) || 0,
      interventionWindow: row.intervention_window,
      urgency: row.urgency,
      recommendation: row.recommendation,
      explanation: row.explanation,
      reasons: Array.isArray(metadata.reasons) ? metadata.reasons : [],
      status: row.status,
      createdAt: row.created_at,
      resolvedAt: metadata.resolvedAt,
      resolvedBy: metadata.resolvedBy,
      resolutionDecision: metadata.resolutionDecision,
      resolutionNotes: metadata.resolutionNotes,
      forecast: metadata.forecast,
      counterfactual: metadata.counterfactual
    };
  }

  async create(record: PendingInterventionRecord): Promise<PendingInterventionRecord> {
    const client = supabaseClient.getClient();
    if (config.storageDriver === 'supabase' && config.supabase.isConfigured && client) {
      const { error } = await client.from('interventions').insert({
        id: record.id,
        session_id: record.sessionId,
        action_event_id: record.actionEventId,
        intervention_window: record.interventionWindow,
        urgency: record.urgency,
        recommendation: record.recommendation,
        current_risk: record.currentRisk,
        predicted_risk: record.predictedRisk,
        intervention_cost: 'MEDIUM',
        explanation: record.explanation,
        status: record.status,
        metadata: {
          agentId: record.agentId,
          agentName: record.agentName,
          action: record.action,
          resource: record.resource,
          resourceType: record.resourceType,
          scope: record.scope,
          sensitivity: record.sensitivity,
          reversibility: record.reversibility,
          trajectoryDeviation: record.trajectoryDeviation,
          riskAcceleration: record.riskAcceleration,
          reasons: record.reasons,
          forecast: record.forecast,
          counterfactual: record.counterfactual
        },
        created_at: record.createdAt
      });
      if (error) {
        console.warn('[PersistentInterventionRepository] Supabase insert failed, falling back to local disk:', error.message);
      }
    }

    this.records.set(record.id, { ...record });
    this.saveToDisk();
    return { ...record };
  }

  async findById(id: string): Promise<PendingInterventionRecord | null> {
    const client = supabaseClient.getClient();
    if (config.storageDriver === 'supabase' && config.supabase.isConfigured && client) {
      const { data, error } = await client
        .from('interventions')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (!error && data) {
        return this.mapRowToRecord(data);
      }
      if (error) {
        console.warn('[PersistentInterventionRepository] Supabase findById failed, reading local cache:', error.message);
      }
    }

    this.loadFromDisk();
    const item = this.records.get(id);
    return item ? { ...item } : null;
  }

  async findBySessionId(sessionId: string): Promise<PendingInterventionRecord[]> {
    const client = supabaseClient.getClient();
    if (config.storageDriver === 'supabase' && config.supabase.isConfigured && client) {
      const { data, error } = await client
        .from('interventions')
        .select('*')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: false });
      if (!error && data) {
        return data.map((row: any) => this.mapRowToRecord(row));
      }
      if (error) {
        console.warn('[PersistentInterventionRepository] Supabase findBySessionId failed, reading local cache:', error.message);
      }
    }

    this.loadFromDisk();
    return Array.from(this.records.values())
      .filter((r: PendingInterventionRecord) => r.sessionId === sessionId)
      .sort((a: PendingInterventionRecord, b: PendingInterventionRecord) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  }

  async findLatestBySessionId(sessionId: string): Promise<PendingInterventionRecord | null> {
    const list = await this.findBySessionId(sessionId);
    return list.length > 0 ? list[0] : null;
  }

  async findPending(): Promise<PendingInterventionRecord[]> {
    const client = supabaseClient.getClient();
    if (config.storageDriver === 'supabase' && config.supabase.isConfigured && client) {
      const { data, error } = await client
        .from('interventions')
        .select('*')
        .eq('status', 'PENDING')
        .order('created_at', { ascending: false });
      if (!error && data) {
        return data.map((row: any) => this.mapRowToRecord(row));
      }
      if (error) {
        console.warn('[PersistentInterventionRepository] Supabase findPending failed, reading local cache:', error.message);
      }
    }

    this.loadFromDisk();
    return Array.from(this.records.values())
      .filter((r: PendingInterventionRecord) => r.status === 'PENDING')
      .sort((a: PendingInterventionRecord, b: PendingInterventionRecord) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  }

  async findAll(): Promise<PendingInterventionRecord[]> {
    const client = supabaseClient.getClient();
    if (config.storageDriver === 'supabase' && config.supabase.isConfigured && client) {
      const { data, error } = await client
        .from('interventions')
        .select('*')
        .order('created_at', { ascending: false });
      if (!error && data) {
        return data.map((row: any) => this.mapRowToRecord(row));
      }
      if (error) {
        console.warn('[PersistentInterventionRepository] Supabase findAll failed, reading local cache:', error.message);
      }
    }

    this.loadFromDisk();
    return Array.from(this.records.values()).sort(
      (a: PendingInterventionRecord, b: PendingInterventionRecord) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async update(record: PendingInterventionRecord): Promise<PendingInterventionRecord> {
    const client = supabaseClient.getClient();
    if (config.storageDriver === 'supabase' && config.supabase.isConfigured && client) {
      const { error } = await client
        .from('interventions')
        .update({
          status: record.status,
          updated_at: new Date().toISOString(),
          metadata: {
            agentId: record.agentId,
            agentName: record.agentName,
            action: record.action,
            resource: record.resource,
            resourceType: record.resourceType,
            scope: record.scope,
            sensitivity: record.sensitivity,
            reversibility: record.reversibility,
            trajectoryDeviation: record.trajectoryDeviation,
            riskAcceleration: record.riskAcceleration,
            reasons: record.reasons,
            forecast: record.forecast,
            counterfactual: record.counterfactual,
            resolvedAt: record.resolvedAt,
            resolvedBy: record.resolvedBy,
            resolutionDecision: record.resolutionDecision,
            resolutionNotes: record.resolutionNotes
          }
        })
        .eq('id', record.id);
      if (error) {
        console.warn('[PersistentInterventionRepository] Supabase update failed, updating local cache:', error.message);
      }
    }

    this.records.set(record.id, { ...record });
    this.saveToDisk();
    return { ...record };
  }

  async clear(): Promise<void> {
    this.records.clear();
    this.saveToDisk();
  }
}

export const interventionRepository: InterventionRepository = config.storageDriver === 'memory'
  ? new InMemoryInterventionRepository()
  : new PersistentInterventionRepository();

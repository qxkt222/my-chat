/**
 * `mychat_companion` storage-domain spec (00-FREEZE §5.1 #24; design 03 §4.8) — per-record layout with
 * four tables (`companions`, `diaries`, `mood_logs`, `proactive`) + a small global.
 *
 * Freeze erratum (same precedent as `mychat_teams.agent_teams`, RUN W5-E ①): FREEZE lists the mood-log
 * table as `moodLogs`, but DSH `dsh-storage-domain` enforces `UNIT_NAME_RE = ^[a-z][a-z0-9_]*$` on
 * domain and table names, so the table is named `mood_logs` (records keep the camelCase `MoodLog` shape).
 *
 * Schemas are `.passthrough()` with field defaults so older/partial records still validate on reopen
 * and new records stay round-trippable.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { DEFAULT_SETTINGS } from './core'

const voiceSchema = z
  .object({
    engine: z.enum(['sapi', 'sherpa', 'none']),
    voiceId: z.string().optional(),
    rate: z.number(),
    pitch: z.number(),
    volume: z.number().default(100),
  })
  .passthrough()

const emotionSchema = z
  .object({
    valence: z.number(),
    arousal: z.number(),
    label: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

const milestoneSchema = z
  .object({
    level: z.number(),
    label: z.string(),
    at: z.string(),
  })
  .passthrough()

export const companionRecordSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    characterId: z.string().optional(),
    avatarPath: z.string().optional(),
    emotionAvatars: z.record(z.string(), z.string()).optional(),
    personaPrompt: z.string(),
    speechStyle: z.string().optional(),
    voice: voiceSchema,
    greetingStyle: z.string().optional(),
    affinity: z.number(),
    level: z.number(),
    emotion: emotionSchema,
    memoryAutoExtract: z.boolean().default(true),
    proactive: z.boolean().default(true),
    diaryEnabled: z.boolean().default(true),
    sessionId: z.string().nullable().optional(),
    sessionIds: z.array(z.string()).default([]),
    milestones: z.array(milestoneSchema).optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

export const diarySchema = z
  .object({
    id: z.string(),
    companionId: z.string(),
    date: z.string(),
    summaryMd: z.string(),
    sessionId: z.string().optional(),
    createdAt: z.string(),
    updatedAt: z.string().optional(),
    auto: z.boolean().optional(),
  })
  .passthrough()

/** Stored as table `mood_logs` (see header erratum); the record shape is the design's `MoodLog`. */
export const moodLogSchema = z
  .object({
    id: z.string(),
    companionId: z.string(),
    date: z.string(),
    label: z.string(),
    score: z.number(),
    note: z.string().optional(),
    createdAt: z.string(),
  })
  .passthrough()

export const proactiveSchema = z
  .object({
    id: z.string(),
    companionId: z.string(),
    scheduleId: z.string(),
    kind: z.enum(['morning', 'night', 'remind', 'anniversary', 'custom']),
    text: z.string(),
    enabled: z.boolean(),
    title: z.string().optional(),
    timing: z.record(z.string(), z.unknown()).optional(),
    sessionId: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    lastDeliveredAt: z.string().optional(),
    deliveryCount: z.number().optional(),
  })
  .passthrough()

const settingsSchema = z
  .object({
    healthHintsEnabled: z.boolean().default(DEFAULT_SETTINGS.healthHintsEnabled),
    dailyAffinityCap: z.number().default(DEFAULT_SETTINGS.dailyAffinityCap),
    lateNightStartHour: z.number().default(DEFAULT_SETTINGS.lateNightStartHour),
    longSessionTurns: z.number().default(DEFAULT_SETTINGS.longSessionTurns),
    diaryAutoEnabled: z.boolean().default(DEFAULT_SETTINGS.diaryAutoEnabled),
    memoryAutoEnabled: z.boolean().default(DEFAULT_SETTINGS.memoryAutoEnabled),
  })
  .passthrough()

const dailySchema = z
  .object({
    date: z.string().default(''),
    gained: z.number().default(0),
    perCompanion: z.record(z.string(), z.number()).default({}),
    interactions: z.number().default(0),
  })
  .passthrough()

const globalV1 = z
  .object({
    schemaVersion: z.literal(1),
    settings: settingsSchema.default({ ...DEFAULT_SETTINGS }),
    daily: dailySchema.default({ date: '', gained: 0, perCompanion: {}, interactions: 0 }),
    activeCompanionId: z.string().nullable().default(null),
  })
  .passthrough()

export const companionDomainSpec = defineDomain({
  name: 'mychat_companion',
  version: 1,
  layout: 'per-record',
  tables: {
    companions: domainTable(companionRecordSchema),
    diaries: domainTable(diarySchema),
    mood_logs: domainTable(moodLogSchema),
    proactive: domainTable(proactiveSchema),
  },
  global: {
    schema: globalV1,
    initial: {
      schemaVersion: 1 as const,
      settings: { ...DEFAULT_SETTINGS },
      daily: { date: '', gained: 0, perCompanion: {}, interactions: 0 },
      activeCompanionId: null,
    },
  },
})

/** Table names of the domain (the FREEZE `moodLogs` entry is stored as `mood_logs`). */
export const COMPANION_TABLES = {
  companions: 'companions',
  diaries: 'diaries',
  moodLogs: 'mood_logs',
  proactive: 'proactive',
} as const

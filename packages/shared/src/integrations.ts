import { z } from 'zod';
import { patchOf } from './zod-utils';

// ---- personal API tokens ------------------------------------------------------------------

export const API_TOKEN_SCOPES = ['READ', 'WRITE'] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scope: z.enum(API_TOKEN_SCOPES).default('READ'),
  /** null = never expires (not recommended) */
  expiresInDays: z.number().int().min(1).max(365).nullable().default(90),
});
export type CreateApiTokenInput = z.infer<typeof createApiTokenSchema>;

/** Prefix of personal tokens (CI tokens use qaf_ci_, share links qaf_share_). */
export const API_TOKEN_PREFIX = 'qaf_pat_';

// ---- outgoing webhooks -------------------------------------------------------------------------

export const WEBHOOK_EVENTS = {
  'bug.created': 'A bug was reported',
  'bug.status_changed': 'A bug moved to another status',
  'bug.assigned': 'A bug was assigned',
  'test_run.completed': 'A test run was completed',
  'automation_run.finished': 'An automation run finished (passed, failed or errored)',
  'release.approval_requested': 'Approval was requested for a release',
  'release.approved': 'Every approver approved a release',
  'release.rejected': 'An approver rejected a release',
  'release.released': 'A release was marked as released',
  'report.ready': 'A report finished building',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS | 'ping';
export const WEBHOOK_EVENT_TYPES = Object.keys(WEBHOOK_EVENTS) as (keyof typeof WEBHOOK_EVENTS)[];

export const webhookEndpointSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.url({ protocol: /^https?$/, message: 'Use an http(s) URL' }).max(2000),
  /** Limit to one project; omit for the whole organization */
  projectId: z.uuid().nullable().optional(),
  events: z
    .array(z.union([z.enum(WEBHOOK_EVENT_TYPES as [string, ...string[]]), z.literal('*')]))
    .min(1, 'Choose at least one event')
    .max(30),
  enabled: z.boolean().default(true),
});
export const updateWebhookEndpointSchema = patchOf(webhookEndpointSchema);
export type WebhookEndpointInput = z.infer<typeof webhookEndpointSchema>;

/** Body of every webhook POST. `id` is the same for all endpoints that get this event. */
export interface WebhookPayload<T = unknown> {
  id: string;
  type: WebhookEvent;
  createdAt: string;
  organization: { id: string; slug: string };
  project: { id: string; key: string; name: string } | null;
  data: T;
}

/** Retry delays after each failed attempt; after the last one the delivery is marked failed. */
export const WEBHOOK_RETRY_DELAYS_SEC = [60, 300, 1800, 7200, 21600] as const;
/** Consecutive failures after which an endpoint is turned off. */
export const WEBHOOK_DISABLE_AFTER = 50;

// ---- integrations: issue trackers and chat ---------------------------------------------------

export const INTEGRATION_KINDS = ['JIRA', 'GITHUB', 'GITLAB', 'SLACK', 'TEAMS'] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];
export const TRACKER_KINDS = ['JIRA', 'GITHUB', 'GITLAB'] as const;
export const CHAT_KINDS = ['SLACK', 'TEAMS'] as const;

const BUG_STATUS_VALUES = [
  'NEW',
  'TRIAGED',
  'IN_PROGRESS',
  'FIXED',
  'READY_FOR_RETEST',
  'CLOSED',
  'REOPENED',
] as const;
const statusMap = z.record(z.string().trim().min(1).max(100), z.enum(BUG_STATUS_VALUES));

/** What a remote status means for the QAForge bug (remote status name, case-insensitive). */
export const DEFAULT_STATUS_MAP: Record<'JIRA' | 'GITHUB' | 'GITLAB', Record<string, (typeof BUG_STATUS_VALUES)[number]>> = {
  JIRA: { 'In Progress': 'IN_PROGRESS', Done: 'FIXED', Resolved: 'FIXED', Closed: 'CLOSED', Reopened: 'REOPENED' },
  GITHUB: { closed: 'FIXED', reopened: 'REOPENED' },
  GITLAB: { closed: 'FIXED', reopened: 'REOPENED' },
};

const chatEvents = z
  .array(z.enum(WEBHOOK_EVENT_TYPES as [string, ...string[]]))
  .min(1, 'Choose at least one event')
  .max(30);
const secret = z.string().trim().min(1).max(5000);
const url = z.url({ protocol: /^https?$/, message: 'Use an http(s) URL' }).max(2000);

const tracker = {
  name: z.string().trim().min(1).max(100),
  /** Create an issue for each new QAForge bug and keep status in sync */
  syncBugs: z.boolean().default(true),
  statusMap: statusMap.optional(),
};

export const integrationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('JIRA'),
    ...tracker,
    baseUrl: url,
    /** Cloud: email + API token (Basic). Data Center: personal access token (Bearer). */
    authType: z.enum(['cloud', 'datacenter']).default('cloud'),
    email: z.string().trim().max(200).default(''),
    token: secret,
    projectKey: z.string().trim().min(1).max(50),
    issueType: z.string().trim().min(1).max(100).default('Bug'),
    importJql: z.string().trim().max(2000).default(''),
  }),
  z.object({
    kind: z.literal('GITHUB'),
    ...tracker,
    apiUrl: url.default('https://api.github.com'),
    owner: z.string().trim().min(1).max(100),
    repo: z.string().trim().min(1).max(100),
    token: secret,
    importLabel: z.string().trim().max(100).default('requirement'),
    bugLabels: z.array(z.string().trim().min(1).max(50)).max(10).default(['bug']),
  }),
  z.object({
    kind: z.literal('GITLAB'),
    ...tracker,
    baseUrl: url.default('https://gitlab.com'),
    /** namespace/project, e.g. acme/payments */
    projectPath: z.string().trim().min(1).max(300),
    token: secret,
    importLabel: z.string().trim().max(100).default('requirement'),
    bugLabels: z.array(z.string().trim().min(1).max(50)).max(10).default(['bug']),
  }),
  z.object({
    kind: z.literal('SLACK'),
    name: z.string().trim().min(1).max(100),
    /** Incoming webhook URL (https://hooks.slack.com/services/…) */
    webhookUrl: url,
    events: chatEvents,
  }),
  z.object({
    kind: z.literal('TEAMS'),
    name: z.string().trim().min(1).max(100),
    /** Teams Workflows (or legacy connector) webhook URL */
    webhookUrl: url,
    events: chatEvents,
  }),
]);
export type IntegrationInput = z.infer<typeof integrationSchema>;

/** Secrets stay out of `config` and are only ever written, never read back by the UI. */
export const INTEGRATION_SECRET_FIELDS = ['token', 'webhookUrl'] as const;

export const importRequirementsSchema = z.object({
  /** Jira: JQL; GitHub/GitLab: label. Defaults to the integration's setting. */
  query: z.string().trim().max(2000).optional(),
});

export const DEFAULT_CHAT_EVENTS: (keyof typeof WEBHOOK_EVENTS)[] = [
  'bug.created',
  'automation_run.finished',
  'release.approval_requested',
  'release.approved',
  'release.rejected',
  'report.ready',
];

import type { WebhookPayload } from '@qaforge/shared';
import { callJson, type HttpOptions } from './http';

export interface ChatMessage {
  title: string;
  text: string;
  facts: [string, string][];
  url: string | null;
  tone: 'good' | 'bad' | 'warn' | 'neutral';
}

type Data = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const lower = (v: unknown) => str(v).replace(/_/g, ' ').toLowerCase();

/** Turn an event into a short chat message. `appUrl` is the QAForge web address, if known. */
export function chatMessage(e: WebhookPayload, appUrl: string | null): ChatMessage {
  const d = (e.data ?? {}) as Data;
  const p = e.project;
  const base =
    appUrl && p ? `${appUrl.replace(/\/+$/, '')}/${e.organization.slug}/p/${p.key}` : null;
  const at = (path: string) => (base ? `${base}/${path}` : null);
  const project = p ? `${p.name}: ` : '';
  switch (e.type) {
    case 'bug.created':
      return {
        title: `${project}${str(d.ref)} ${str(d.title)}`,
        text: `New ${lower(d.severity)} bug`,
        facts: [
          ['Severity', lower(d.severity)],
          ['Priority', lower(d.priority)],
        ],
        url: at(`bugs/${str(d.ref)}`),
        tone: d.severity === 'BLOCKER' || d.severity === 'CRITICAL' ? 'bad' : 'warn',
      };
    case 'bug.status_changed':
      return {
        title: `${project}${str(d.ref)} is now ${lower(d.status)}`,
        text: str(d.title),
        facts: [
          ['From', lower(d.previousStatus)],
          ['To', lower(d.status)],
        ],
        url: at(`bugs/${str(d.ref)}`),
        tone: d.status === 'CLOSED' || d.status === 'FIXED' ? 'good' : 'neutral',
      };
    case 'bug.assigned':
      return {
        title: `${project}${str(d.ref)} was assigned`,
        text: str(d.title),
        facts: [],
        url: at(`bugs/${str(d.ref)}`),
        tone: 'neutral',
      };
    case 'test_run.completed': {
      const r = (d.results ?? {}) as Record<string, number>;
      return {
        title: `${project}${str(d.ref)} ${str(d.name)} completed`,
        text: `${r.PASSED ?? 0} passed, ${r.FAILED ?? 0} failed, ${r.BLOCKED ?? 0} blocked`,
        facts: d.build ? [['Build', str(d.build)]] : [],
        url: at(`runs/${str(d.ref)}`),
        tone: (r.FAILED ?? 0) > 0 ? 'bad' : 'good',
      };
    }
    case 'automation_run.finished': {
      const t = (d.totals ?? {}) as Record<string, number>;
      return {
        title: `${project}${str(d.ref)} ${lower(d.status)}`,
        text: d.error
          ? str(d.error).slice(0, 300)
          : `${t.passed ?? 0} of ${t.total ?? 0} passed${t.flaky ? `, ${t.flaky} flaky` : ''}`,
        facts: [
          ['Trigger', lower(d.trigger)],
          ...(d.build ? [['Build', str(d.build)] as [string, string]] : []),
        ],
        url: at(`automation/runs/${str(d.ref)}`),
        tone: d.status === 'PASSED' ? 'good' : 'bad',
      };
    }
    case 'release.approval_requested':
      return {
        title: `${project}${str(d.ref)} ${str(d.name)} ${str(d.version)} needs approval`,
        text: `Readiness ${str(d.readiness)}/100`,
        facts: [],
        url: at(`releases/${str(d.ref)}`),
        tone: 'neutral',
      };
    case 'release.approved':
    case 'release.rejected':
    case 'release.released':
      return {
        title: `${project}${str(d.ref)} ${str(d.name)} ${str(d.version)} ${e.type.split('.')[1]}`,
        text:
          str(d.comment) || (d.readiness !== undefined ? `Readiness ${str(d.readiness)}/100` : ''),
        facts: [],
        url: at(`releases/${str(d.ref)}`),
        tone: e.type === 'release.rejected' ? 'bad' : 'good',
      };
    case 'report.ready': {
      const kpis = (Array.isArray(d.kpis) ? d.kpis : []) as { label: string; value: unknown }[];
      return {
        title: `${project}${str(d.title)} is ready`,
        text: d.verdict ? `Verdict: ${lower(d.verdict).replace('no go', 'no-go')}` : '',
        facts: kpis.slice(0, 5).map((k) => [k.label, str(k.value)]),
        url: at(`reports/${str(d.id)}`),
        tone: d.verdict === 'NO_GO' ? 'bad' : d.verdict === 'GO' ? 'good' : 'neutral',
      };
    }
    default:
      return {
        title: `${project}${e.type}`,
        text: 'Test message from QAForge',
        facts: [],
        url: null,
        tone: 'neutral',
      };
  }
}

const EMOJI = {
  good: ':white_check_mark:',
  bad: ':red_circle:',
  warn: ':large_orange_circle:',
  neutral: ':large_blue_circle:',
};

/** Slack incoming webhook: Block Kit with a plain-text fallback. */
export function slackPayload(m: ChatMessage) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    text: `${m.title}${m.text ? ` — ${m.text}` : ''}`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${EMOJI[m.tone]} *${m.url ? `<${m.url}|${esc(m.title)}>` : esc(m.title)}*${m.text ? `\n${esc(m.text)}` : ''}`,
        },
      },
      ...(m.facts.length
        ? [
            {
              type: 'context',
              elements: m.facts.map(([k, v]) => ({
                type: 'mrkdwn',
                text: `*${esc(k)}:* ${esc(v)}`,
              })),
            },
          ]
        : []),
    ],
  };
}

/** Teams (Workflows or legacy connector) webhook: an Adaptive Card. */
export function teamsPayload(m: ChatMessage) {
  const color = { good: 'Good', bad: 'Attention', warn: 'Warning', neutral: 'Accent' }[m.tone];
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            {
              type: 'TextBlock',
              text: m.title,
              weight: 'Bolder',
              size: 'Medium',
              wrap: true,
              color,
            },
            ...(m.text ? [{ type: 'TextBlock', text: m.text, wrap: true }] : []),
            ...(m.facts.length
              ? [{ type: 'FactSet', facts: m.facts.map(([title, value]) => ({ title, value })) }]
              : []),
          ],
          actions: m.url ? [{ type: 'Action.OpenUrl', title: 'Open in QAForge', url: m.url }] : [],
        },
      },
    ],
  };
}

export async function sendChat(
  kind: 'SLACK' | 'TEAMS',
  webhookUrl: string,
  m: ChatMessage,
  http: HttpOptions,
) {
  await callJson(
    webhookUrl,
    { method: 'POST', body: kind === 'SLACK' ? slackPayload(m) : teamsPayload(m) },
    http,
  );
}

import { batteryIcon, drivingWindow, formatCountdown, recoveryCountdown, remainingPercent, validResetAt, windowLength } from './battery';
import { localizeDetail, t, type MessageKey } from './i18n';
import type { ErrorKind, Language, Provider, ResolvedSettings, UsageWindow, ViewState } from './types';

type Thresholds = ResolvedSettings['thresholds'];
type ItemColor = 'agentBattery.warningForeground' | 'agentBattery.criticalForeground';
export interface RenderedStatus {
  main: string;
  accessibilityLabel: string;
  countdown: string;
  hasCountdown: boolean;
  tooltip: string;
  color?: ItemColor;
}

const icons: Record<ErrorKind, string> = {
  not_logged_in: 'account',
  credential_unavailable: 'key',
  unsupported_auth: 'circle-slash',
  auth_expired: 'warning',
  network: 'cloud-offline',
  api_error: 'question',
};

const planNames = new Map(Object.entries({
  free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', promax: 'Pro Max',
  team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu',
}));

export function safePlan(plan: string, language: Language): string {
  return /^[a-z0-9_]{1,32}$/.test(plan) ? plan : t(language, 'otherPlan');
}

function clampThreshold(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(1, value)) : fallback;
}

export function normalizeThresholds(warningValue: unknown, criticalValue: unknown): Thresholds & { swapped: boolean } {
  const warning = clampThreshold(warningValue, 80);
  const critical = clampThreshold(criticalValue, 95);
  if (critical < warning) return { warning: critical, critical: warning, swapped: true };
  return { warning, critical, swapped: false };
}

function clockTime(date: Date, includeSeconds = false): string {
  const parts = [date.getHours(), date.getMinutes()];
  if (includeSeconds) parts.push(date.getSeconds());
  return parts.map((part) => String(part).padStart(2, '0')).join(':');
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\|*_`[\]<>]/g, '\\$&');
}

const months = new Intl.DateTimeFormat('en', { month: 'short' });

export function formatAbsoluteTime(resetAt: number, now: number, language: Language): string {
  const reset = new Date(resetAt);
  const today = new Date(now);
  const time = clockTime(reset);
  if (sameDay(reset, today)) return t(language, 'today', time);
  const tomorrow = new Date(now);
  tomorrow.setDate(today.getDate() + 1);
  if (sameDay(reset, tomorrow)) return t(language, 'tomorrow', time);
  const month = language === 'en' ? months.format(reset) : reset.getMonth() + 1;
  return t(language, 'date', month, reset.getDate(), time);
}

export function formatRelativeTime(ms: number, language: Language): string {
  if (ms <= 0) return t(language, 'relative.now');
  const minutes = Math.floor(ms / 60_000);
  if (minutes === 0) return t(language, 'relative.lessThanMinute');
  if (minutes < 60) return t(language, 'relative.minutes', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60
    ? t(language, 'relative.hoursMinutes', hours, minutes % 60)
    : t(language, 'relative.hours', hours);
  const days = Math.floor(hours / 24);
  return hours % 24
    ? t(language, 'relative.daysHours', days, hours % 24)
    : t(language, 'relative.days', days);
}

export function resetTime(window: UsageWindow, now: number, language: Language): string {
  const { resetAt } = window;
  return validResetAt(resetAt)
    ? t(language, 'resetTime', formatAbsoluteTime(resetAt, now, language), formatRelativeTime(resetAt - now, language))
    : t(language, 'unknown');
}

export function orderedWindows(windows: readonly UsageWindow[]): UsageWindow[] {
  return [...windows].sort((a, b) => windowLength(a) - windowLength(b));
}

function longLabel(label: string, language: Language): string {
  const match = /^(\d+)([dhm])$/.exec(label);
  if (!match) return label;
  const count = Number(match[1]);
  switch (match[2]) {
    case 'd': return t(language, count === 1 ? 'window.day' : 'window.days', count);
    case 'h': return t(language, count === 1 ? 'window.hour' : 'window.hours', count);
    default: return t(language, count === 1 ? 'window.minute' : 'window.minutes', count);
  }
}

export function errorLabel(error: ErrorKind, language: Language): string {
  return t(language, `err.${error}`);
}

export function errorHint(provider: Provider, error: ErrorKind, language: Language): string {
  return t(language, provider.errorHintKey(error) as MessageKey);
}

function renderError(
  provider: Provider, state: Extract<ViewState, { kind: 'error' }>, language: Language, label: string, busy: boolean,
): RenderedStatus {
  const { error, detail, consecutiveAuthExpired } = state;
  const paragraphs = [
    t(language, 'errorTitle', escapeMarkdown(provider.displayName), errorLabel(error, language)),
    errorHint(provider, error, language),
  ];
  if (error === 'auth_expired' && consecutiveAuthExpired >= 3) paragraphs.push(t(language, 'hint.reloginAfter', consecutiveAuthExpired));
  if (detail) paragraphs.push(t(language, 'errorDetail', escapeMarkdown(localizeDetail(detail, language))));
  paragraphs.push(t(language, 'seeAll'));

  return {
    main: `${label} $(${busy ? 'sync~spin' : icons[error]})`,
    accessibilityLabel: t(language, 'status.error', provider.displayName, errorLabel(error, language)),
    countdown: '', hasCountdown: false, tooltip: paragraphs.join('\n\n'),
    color: error === 'auth_expired' || error === 'api_error' ? 'agentBattery.warningForeground' : undefined,
  };
}

function usageTooltip(
  provider: Provider, state: Extract<ViewState, { kind: 'ok' }>, language: Language, now: number,
): string {
  const { snapshot, stale } = state;
  const { plan } = snapshot;
  const name = escapeMarkdown(provider.displayName);
  const title = plan ? `**${name}** · ${escapeMarkdown(planNames.get(plan) ?? safePlan(plan, language))}` : `**${t(language, 'usageTitle', name)}**`;
  const rows = orderedWindows(snapshot.windows).map((window) =>
    `| ${escapeMarkdown(longLabel(window.label, language))} | ${remainingPercent(window.usedPercent)}% | ` +
    `${100 - remainingPercent(window.usedPercent)}% | ${escapeMarkdown(resetTime(window, now, language))} |`,
  );
  const headers = ['windowHeader', 'remainingHeader', 'usedHeader', 'resetHeader'] as const;
  const table = [`| ${headers.map((key) => t(language, key)).join(' | ')} |`, '| :-- | --: | --: | :-- |', ...rows];
  const paragraphs = [title, table.join('\n')];
  if (snapshot.limitReached) paragraphs.push(t(language, 'limitReached', name));
  const fetchedAt = new Date(snapshot.fetchedAt);
  if (stale) paragraphs.push(t(language, 'staleNote',
    errorLabel(stale.error, language), escapeMarkdown(localizeDetail(stale.message, language)), clockTime(fetchedAt)));
  paragraphs.push(t(language, 'updatedFooter', clockTime(fetchedAt, true)));
  return paragraphs.join('\n\n');
}

export function render(
  provider: Provider, state: ViewState, settings: ResolvedSettings, now: number, busy = false,
): RenderedStatus {
  const { language, display, agentLabel, thresholds } = settings;
  const label = agentLabel === 'icon' && provider.iconId ? `$(${provider.iconId})` : provider.shortLabel;
  if (state.kind === 'loading') {
    return {
      main: `${label} $(sync~spin)`, accessibilityLabel: t(language, 'status.refreshing', provider.displayName),
      countdown: '', hasCountdown: false, tooltip: t(language, 'loading', provider.displayName),
    };
  }
  if (state.kind === 'error') return renderError(provider, state, language, label, busy);

  const { snapshot, stale } = state;
  const window = drivingWindow(snapshot.windows, settings.drivingWindow);
  const used = window?.usedPercent ?? 0;
  const remaining = snapshot.limitReached ? 0 : remainingPercent(used);
  const reset = snapshot.limitReached
    ? recoveryCountdown(snapshot.windows, now)
    : display === 'battery' ? undefined : formatCountdown(window?.resetAt, now);

  const main = display === 'text'
    ? `${label} ${remaining}%`
    : `${label} $(${busy ? 'sync~spin' : batteryIcon(remaining)})`;
  const accessibilityLabel = t(language, 'status.remaining', provider.displayName, remaining);
  const countdown = [reset && (display === 'text' ? `· ${reset}` : reset), stale && '$(history)'].filter(Boolean).join(' ');
  const color = snapshot.limitReached || used >= thresholds.critical
    ? 'agentBattery.criticalForeground'
    : used >= thresholds.warning ? 'agentBattery.warningForeground' : undefined;
  return { main, accessibilityLabel, countdown, hasCountdown: reset !== undefined, color, tooltip: usageTooltip(provider, state, language, now) };
}

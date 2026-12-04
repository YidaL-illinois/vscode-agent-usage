export type ProviderId = 'codex';
export type ErrorKind = 'not_logged_in' | 'credential_unavailable' | 'unsupported_auth'
  | 'auth_expired' | 'network' | 'api_error';

export interface UsageWindow {
  id: string;
  usedPercent: number;
  windowSeconds?: number;
  resetAt?: number;
  label: string;
}

export interface UsageSnapshot {
  plan?: string;
  windows: UsageWindow[];
  limitReached: boolean;
  fetchedAt: number;
  fieldNames: string[];
}

export type ProviderResult =
  | { kind: 'ok'; snapshot: UsageSnapshot; accountKey?: string; http?: { status: number; ms: number } }
  | { kind: 'error'; error: ErrorKind; transient: boolean; detail?: string; accountKey?: string; http?: { status?: number; ms: number } };

export type Language = 'en' | 'zh-cn';
export type DrivingWindow = 'tightest' | 'short' | 'long';

export interface ResolvedSettings {
  agents: string[];
  display: 'battery' | 'batteryCountdown' | 'text';
  agentLabel: 'icon' | 'letter';
  drivingWindow: DrivingWindow;
  refreshIntervalMinutes: number;
  thresholds: { warning: number; critical: number };
  pauseWhenUnfocused: boolean;
  language: Language;
  codexHome: string;
}

export interface ProviderContext {
  settings: ResolvedSettings;
  userAgent: string;
  now: () => number;
  registerSecret(value: string): void;
  reportAccount(accountKey: string): void;
}

export interface Provider {
  id: ProviderId;
  shortLabel: string;
  iconId?: string;
  displayName: string;
  detect(ctx: ProviderContext): Promise<boolean>;
  fetch(ctx: ProviderContext, signal: AbortSignal): Promise<ProviderResult>;
  watchTargets(ctx: ProviderContext): { dir: string; file: string }[];
  errorHintKey(error: ErrorKind): string;
}

export type ViewState =
  | { kind: 'loading' }
  | { kind: 'ok'; snapshot: UsageSnapshot; stale?: { error: ErrorKind; message: string } }
  | { kind: 'error'; error: ErrorKind; detail?: string; consecutiveAuthExpired: number };

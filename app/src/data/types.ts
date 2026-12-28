// Row shapes from supabase/migrations/0001_init.sql, minus the columns the page does not use.
export type RunStatus = 'queued' | 'running' | 'finished' | 'stopped' | 'failed';
export type FindingStatus = 'waiting' | 'proven' | 'opinion' | 'unproven';

export type FindingKind = 'bug' | 'workaround';

export interface Worker { id: string; name: string; last_seen: string }
export interface Project { id: string; worker_id: string; name: string; available: boolean }
export interface Run {
  id: string;
  project_id: string;
  status: RunStatus;
  stop_requested: boolean;
  minutes: number;
  files_total: number;
  files_read: number;
  problems: string[];
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  findings: { status: FindingStatus; kind: FindingKind }[];
}
export interface Edit { find: string; replace: string }
export interface Finding {
  id: string;
  run_id: string;
  position: number;
  status: FindingStatus;
  kind: FindingKind;
  severity: 'high' | 'medium' | 'low';
  file: string;
  line: number | null;
  title: string;
  why: string;
  suggestion: string | null;
  reason: string | null;
  explanation: string | null;
  test: string | null;
  edits: Edit[] | null;
  evidence: string | null;
}

export interface Home { workers: Worker[]; projects: Project[]; runs: Run[] }
/** Rows that were just added or changed. */
export interface Changes { workers?: Worker[]; projects?: Project[]; runs?: Run[]; findings?: Finding[] }
export interface NewRun { project_id: string; minutes: number; max_proofs: number }
export interface PushKeys { endpoint: string; keys: Record<string, string> }

/** Everything the page needs from a server. Failures are thrown as UserError, ready to show. */
export interface Backend {
  /** Calls back with the signed-in email, or null, now and on every change. */
  onUser(callback: (email: string | null) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  loadHome(): Promise<Home>;
  loadRun(id: string): Promise<{ run: Run; findings: Finding[] } | null>;
  startRun(run: NewRun): Promise<void>;
  /** Also resolves when the run had already ended; load again to see how. */
  stopRun(id: string): Promise<void>;
  /** `onGap` means changes may have been missed or rows deleted, so load again. */
  watch(onChanges: (changes: Changes) => void, onGap: () => void): () => void;
  savePush(subscription: PushKeys): Promise<void>;
  removePush(endpoint: string): Promise<void>;
}

export class UserError extends Error {}

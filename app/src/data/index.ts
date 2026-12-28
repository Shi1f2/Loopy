import { createDemo } from './demo.ts';
import { createSupabase } from './supabase.ts';
import type { Backend } from './types.ts';

const { VITE_SUPABASE_URL: url, VITE_SUPABASE_KEY: key } = import.meta.env;

export const DEMO = import.meta.env.VITE_DEMO === '1';
/** null when the build was made without its settings. */
export const backend: Backend | null = import.meta.env.VITE_DEMO === '1' ? createDemo() : url && key ? createSupabase(url, key) : null;

/**
 * Runtime settings take precedence. The build fallback is defined only for the
 * server webpack target, for Amplify environments without custom runtime vars.
 */
export function agentEnvironment(name: string): string | undefined {
  const runtime = process.env[name]?.trim();
  if (runtime) return runtime;
  const raw = process.env.ARELLS_AGENTS_BUILD_CONFIG;
  if (!raw) return undefined;
  try {
    const value = (JSON.parse(raw) as Record<string, string>)[name];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

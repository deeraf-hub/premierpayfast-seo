/**
 * Long-running work that is started by a request but finishes after the response
 * (crawls, GSC syncs, "run now" jobs). On a normal server nothing extra is needed.
 * On serverless hosting (Vercel) the entry point installs a hook that keeps the
 * function alive until the work settles, up to the platform's time limit.
 */
type BackgroundHook = (work: Promise<unknown>) => void;

let hook: BackgroundHook | null = null;

export function setBackgroundHook(fn: BackgroundHook | null): void {
  hook = fn;
}

export function background<T>(work: Promise<T>): Promise<T> {
  if (hook) hook(work.catch(() => undefined));
  return work;
}

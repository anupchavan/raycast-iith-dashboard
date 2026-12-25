import { Cache } from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { createHash } from "node:crypto";
import { useRef } from "react";
import { OffCampusError } from "./api";
import { showError } from "./errors";

// When each view last loaded fresh data, so an off-campus notice can say how old the saved copy is.
const savedAt = new Cache({ namespace: "saved-at" });

function ago(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function fnKey(fn: (...args: never[]) => unknown): string {
  const hash = createHash("sha1").update(fn.toString()).digest("hex").slice(0, 12);
  return fn.name ? `${fn.name}:${hash}` : hash;
}

/**
 * Loads from Disha with the last result shown immediately from cache and refreshed in the
 * foreground, attaching a Retry action to failure toasts.
 */
export function useDisha<T, A extends unknown[]>(
  fn: (...args: A) => Promise<T>,
  args: A,
  options: { execute?: boolean; failureTitle?: string; onData?: (data: T) => void } = {},
) {
  const retryRef = useRef<() => void>(undefined);
  const hasDataRef = useRef(false);
  const key = `${fnKey(fn)}:${JSON.stringify(args)}`;
  const result = useCachedPromise(fn, args, {
    execute: options.execute,
    keepPreviousData: true,
    onData: (data) => {
      savedAt.set(key, String(Date.now()));
      options.onData?.(data);
    },
    onError: (e) => {
      if (e instanceof OffCampusError) {
        // With nothing saved, the empty view already says why; a toast would repeat it.
        if (!hasDataRef.current) return;
        const at = Number(savedAt.get(key));
        void showFailureToast(e, {
          title: at ? `Off Campus · Saved ${ago(Date.now() - at)}` : "Off Campus · Showing saved data",
          message: "Connect to IITH VPN",
          primaryAction: {
            title: "Retry",
            onAction: (toast) => {
              toast.hide();
              retryRef.current?.();
            },
          },
        });
        return;
      }
      void showError(options.failureTitle ?? "Unable to reach Disha", e, () => retryRef.current?.());
    },
  });
  retryRef.current = result.revalidate;
  hasDataRef.current = result.data !== undefined;
  return result;
}

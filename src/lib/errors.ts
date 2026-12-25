import { showFailureToast } from "@raycast/utils";
import { AuthError, DishaError, OffCampusError } from "./api";
import { clearSession } from "./session";

export function errorMessage(e: unknown): string {
  if (e instanceof OffCampusError) return `You're off campus. ${e.message} to refresh.`;
  if (e instanceof DishaError) {
    if (e.retryAfterSeconds) return `${e.message} Try again in ${Math.ceil(e.retryAfterSeconds / 60)} min.`;
    return e.message;
  }
  return e instanceof Error ? e.message : "Something went wrong.";
}

/** Shows a failure toast (with optional Retry action). An ended login returns the command to login. */
export async function showError(title: string, e: unknown, onRetry?: () => void) {
  if (e instanceof AuthError) {
    // Clearing the session notifies <Authenticated> to render the inline OTP form without
    // ejecting the user back to Raycast Root Search (which popToRoot() would do).
    await clearSession();
    await showFailureToast(e, { title, message: errorMessage(e) });
    return;
  }
  // Off campus, the cached view stays up; the toast only says why it can't refresh.
  const offCampus = e instanceof OffCampusError;
  await showFailureToast(e, {
    title: offCampus ? "Off Campus" : title,
    message: offCampus ? e.message : errorMessage(e),
    primaryAction: onRetry
      ? {
          title: "Retry",
          onAction: (toast) => {
            toast.hide();
            onRetry();
          },
        }
      : undefined,
  });
}

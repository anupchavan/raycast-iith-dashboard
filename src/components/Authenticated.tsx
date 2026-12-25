import {
  Action,
  ActionPanel,
  Alert,
  Color,
  Icon,
  LaunchType,
  List,
  PopToRootType,
  Toast,
  confirmAlert,
  getPreferenceValues,
  launchCommand,
  openExtensionPreferences,
  showHUD,
  showToast,
} from "@raycast/api";
import { ReactNode, useEffect, useRef, useState } from "react";
import {
  Profile,
  clearSession,
  getProfile,
  logOut,
  onProfileChange,
  profileMatchesEmail,
  restoreProfile,
} from "../lib/session";
import { OtpForm } from "./OtpForm";

let lastProfile: Profile | undefined;

/**
 * Who is logged in. Pushed views aren't rendered inside <Authenticated>, so once the session ends
 * keep returning the last profile instead of throwing during render. Their next request fails with
 * AuthError, and showError clears the session so the root view shows the OTP form.
 */
export function useProfile(): Profile {
  const profile = getProfile() ?? lastProfile;
  if (!profile) throw new Error("Not logged in");
  lastProfile = profile;
  return profile;
}

function instituteEmail(raw: string | undefined): string | undefined {
  const e = (raw ?? "").trim().toLowerCase();
  return /^[^@\s]+@([a-z0-9-]+\.)*iith\.ac\.in$/.test(e) ? e : undefined;
}

function clearMismatchedSession() {
  return clearSession().then(() =>
    launchCommand({ name: "next-class", type: LaunchType.Background }).catch(() => undefined),
  );
}

/**
 * Wraps every authenticated view command. A logged-in command renders immediately from cache
 * with zero auth network calls; tokens refresh on demand only when a request needs Disha.
 * Without an active session, the command shows the OTP form inline (no separate Log In command).
 */
export function Authenticated({ children }: { children: ReactNode }) {
  const email = instituteEmail(getPreferenceValues<Preferences>().email);
  const [profile, setProfile] = useState(getProfile);
  const [checking, setChecking] = useState(!profile);

  useEffect(() => onProfileChange(setProfile), []);
  // Reads the stored login once; it holds tokens, so it is never cached.
  const restoring = useRef(false);
  useEffect(() => {
    if (restoring.current) return;
    restoring.current = true;
    if (!checking) return;
    restoreProfile()
      .then((p) => p && setProfile(p))
      .finally(() => setChecking(false));
  }, []);

  // The email preference changed: the stored login belongs to a different account.
  const mismatch = !!profile && !!email && !profileMatchesEmail(profile, email);
  useEffect(() => {
    if (mismatch) void clearMismatchedSession();
  }, [mismatch]);

  if (!email) {
    return (
      <List>
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Invalid Institute Email"
          description="Enter your @iith.ac.in email address in extension preferences to log in to Disha."
          actions={
            <ActionPanel>
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      </List>
    );
  }
  if (checking || mismatch) return <List isLoading />;
  if (!profile) return <OtpForm email={email} onLoggedIn={() => setProfile(getProfile())} />;
  return <>{children}</>;
}

export function LogOutAction() {
  const busy = useRef(false);
  return (
    <Action
      title="Log out"
      icon={Icon.Logout}
      style={Action.Style.Destructive}
      onAction={async () => {
        if (busy.current) return;
        const ok = await confirmAlert({
          title: "Log Out of Disha?",
          message: "Your saved session and cached data will be cleared. You'll need a new OTP to log in again.",
          icon: { source: Icon.Logout, tintColor: Color.Red },
          primaryAction: { title: "Log Out", style: Alert.ActionStyle.Destructive },
        });
        if (!ok) return;
        busy.current = true;
        const toast = await showToast({ style: Toast.Style.Animated, title: "Logging out…" });
        try {
          // Finish clearing storage/caches and revoking the token before Raycast unloads the command,
          // without notifying listeners (which would mount OtpForm and immediately request a new OTP).
          const { revokedRemotely } = await logOut({ silent: true });
          // Immediately clear Next Class menu bar and its Root Search subtitle from the wiped cache.
          await launchCommand({ name: "next-class", type: LaunchType.Background }).catch(() => undefined);
          await toast.hide();
          await showHUD(revokedRemotely ? "Logged out of Disha" : "Logged out locally (couldn't reach Disha)", {
            clearRootSearch: true,
            popToRootType: PopToRootType.Immediate,
          });
        } finally {
          busy.current = false;
        }
      }}
    />
  );
}

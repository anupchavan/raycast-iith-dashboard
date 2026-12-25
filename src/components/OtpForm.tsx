import {
  Action,
  ActionPanel,
  Form,
  Icon,
  LocalStorage,
  Toast,
  openExtensionPreferences,
  showToast,
} from "@raycast/api";
import { showFailureToast, useForm } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { DishaError, OffCampusError, auth, web } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { startSession } from "../lib/session";

const CHALLENGE_KEY = "otpChallenge";
/** Reopening a command within 5 minutes reuses the OTP already emailed instead of spamming another. */
const REUSE_MS = 5 * 60_000;

type Challenge = { email: string; id: string; destination?: string; at: number };

/**
 * Shown inline inside any command when there is no live login. The institute email comes from
 * extension preferences; the 6-digit OTP is sent only to pulse.iith.ac.in and never stored.
 */
export function OtpForm({ email, onLoggedIn }: { email: string; onLoggedIn: () => void }) {
  const [challenge, setChallenge] = useState<Challenge>();
  const [note, setNote] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const startedFor = useRef<string>(undefined);

  async function guarded(fn: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      busy.current = false;
      setBusy(false);
    }
  }

  const { handleSubmit, itemProps, reset, setValidationError } = useForm<{ otp: string }>({
    validation: {
      otp: (value) => (/^\d{6}$/.test((value ?? "").trim()) ? undefined : "Enter the 6-digit OTP"),
    },
    onSubmit(values) {
      if (!challenge || challenge.email !== email) {
        void showToast({
          style: Toast.Style.Failure,
          title: "No OTP sent yet",
          message: "Use Resend OTP to try again",
        });
        return false;
      }
      void guarded(async () => {
        const toast = await showToast({ style: Toast.Style.Animated, title: "Logging in" });
        try {
          const tokens = await auth.verifyOtp(challenge.id, values.otp.trim());
          await startSession(tokens, email);
          await LocalStorage.removeItem(CHALLENGE_KEY);
          toast.style = Toast.Style.Success;
          toast.title = "Logged in to Disha";
          onLoggedIn();
        } catch (e) {
          await toast.hide();
          reset({ otp: "" });
          await showFailureToast(e, {
            title: e instanceof OffCampusError ? "Off Campus" : "Unable to log in",
            message: e instanceof OffCampusError ? e.message : errorMessage(e),
          });
        }
      });
    },
  });

  const sendOtp = (again: boolean) =>
    guarded(async () => {
      const toast = await showToast({ style: Toast.Style.Animated, title: "Sending OTP" });
      try {
        // Never resend a challenge belonging to a previous email preference or one that has expired.
        const current = challenge?.email === email ? challenge : undefined;
        const canResend = again && !!current && Date.now() - current.at < REUSE_MS;
        let res;
        if (canResend) {
          try {
            res = await auth.resendOtp(current.id);
          } catch (e) {
            // If the previous challenge expired or was invalidated, fall back to a fresh OTP request.
            const status = e instanceof DishaError ? e.status : undefined;
            if (e instanceof OffCampusError || !status || status < 400 || status >= 500 || status === 429) throw e;
            await LocalStorage.removeItem(CHALLENGE_KEY);
            setChallenge(undefined);
            res = await auth.requestOtp(email);
          }
        } else {
          res = await auth.requestOtp(email);
        }
        const id = res.challenge_id ?? current?.id;
        if (res.otp_required === false || !id) {
          await toast.hide();
          setNote(res.message ?? "Disha didn't send an OTP for this email.");
          setFailed(true);
          return;
        }
        const next: Challenge = {
          email,
          id,
          destination: res.masked_destination ?? current?.destination,
          at: Date.now(),
        };
        await LocalStorage.setItem(CHALLENGE_KEY, JSON.stringify(next));
        setChallenge(next);
        setNote(undefined);
        setFailed(false);
        setValidationError("otp", undefined);
        toast.style = Toast.Style.Success;
        toast.title = "Sent OTP";
        toast.message = next.destination ?? email;
      } catch (e) {
        await toast.hide();
        setFailed(true);
        await showFailureToast(e, {
          title: e instanceof OffCampusError ? "Off Campus" : "Unable to send OTP",
          message: e instanceof OffCampusError ? e.message : errorMessage(e),
        });
      }
    });

  useEffect(() => {
    if (startedFor.current === email) return;
    startedFor.current = email;
    (async () => {
      let saved: Challenge | null = null;
      try {
        saved = JSON.parse((await LocalStorage.getItem<string>(CHALLENGE_KEY)) ?? "null") as Challenge | null;
      } catch {
        await LocalStorage.removeItem(CHALLENGE_KEY);
      }
      if (saved?.email === email && typeof saved.id === "string" && Date.now() - saved.at < REUSE_MS) {
        setChallenge(saved);
        return;
      }
      setChallenge(undefined);
      await sendOtp(false);
    })();
  }, [email]);

  const sent = challenge?.email === email ? challenge : undefined;
  const destination = sent?.destination ?? email;

  return (
    <Form
      isLoading={isBusy}
      searchBarAccessory={<Form.LinkAccessory target={web.home} text="Open Disha" />}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Log in" icon={Icon.Key} onSubmit={handleSubmit} />
          <Action
            title="Resend OTP"
            icon={Icon.Envelope}
            shortcut={{
              macOS: { modifiers: ["cmd", "shift"], key: "r" },
              Windows: { modifiers: ["ctrl", "shift"], key: "r" },
            }}
            onAction={() => sendOtp(true)}
          />
          <ActionPanel.Section>
            <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
          </ActionPanel.Section>
        </ActionPanel>
      }
    >
      <Form.Description
        title={note ? "Log In to Disha" : failed ? "OTP Not Sent To" : sent ? "OTP Sent To" : "Sending OTP To"}
        text={note ?? (sent && !failed ? destination : email)}
      />
      <Form.TextField title="OTP" placeholder="123456" autoFocus {...itemProps.otp} />
    </Form>
  );
}

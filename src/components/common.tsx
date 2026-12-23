import { Action, ActionPanel, Icon, Keyboard } from "@raycast/api";
import { LogOutAction } from "./Authenticated";

/** Standard Disha trailing action sections: Open in Browser, Refresh, and Log Out. */
export function CommonActions({ url, onRefresh }: { url?: string; onRefresh?: () => void }) {
  return (
    <>
      {(url || onRefresh) && (
        <ActionPanel.Section>
          {url && <Action.OpenInBrowser url={url} shortcut={Keyboard.Shortcut.Common.Open} />}
          {onRefresh && (
            <Action
              title="Refresh"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={onRefresh}
            />
          )}
        </ActionPanel.Section>
      )}
      <ActionPanel.Section>
        <LogOutAction />
      </ActionPanel.Section>
    </>
  );
}

export function CopyCourseCodeAction({
  code,
  shortcut = Keyboard.Shortcut.Common.Copy,
}: {
  code: string;
  shortcut?: Keyboard.Shortcut;
}) {
  return <Action.CopyToClipboard title="Copy Course Code" content={code} shortcut={shortcut} />;
}

export function CopyCourseActions(props: {
  code?: string;
  name?: string;
  room?: string;
  instructor?: string;
  grade?: string;
  /** Skip Copy Course Code when it is already a primary or secondary action above. */
  omitCode?: boolean;
  /** Skip Copy Room when it is already a primary or secondary action above. */
  omitRoom?: boolean;
}) {
  const { code, name, room, instructor, grade, omitCode, omitRoom } = props;
  const hasAny = (!omitCode && code) || name || (!omitRoom && room) || instructor || grade;
  if (!hasAny) return null;

  return (
    <ActionPanel.Section title="Copy">
      {!omitCode && code && (
        <Action.CopyToClipboard title="Copy Course Code" content={code} shortcut={Keyboard.Shortcut.Common.Copy} />
      )}
      {name && (
        <Action.CopyToClipboard title="Copy Course Name" content={name} shortcut={Keyboard.Shortcut.Common.CopyName} />
      )}
      {!omitRoom && room && (
        <Action.CopyToClipboard
          title="Copy Room"
          content={room}
          shortcut={{
            macOS: { modifiers: ["cmd", "shift"], key: "r" },
            Windows: { modifiers: ["ctrl", "shift"], key: "r" },
          }}
        />
      )}
      {instructor && <Action.CopyToClipboard title="Copy Instructor" content={instructor} />}
      {grade && <Action.CopyToClipboard title="Copy Grade" content={grade} />}
    </ActionPanel.Section>
  );
}

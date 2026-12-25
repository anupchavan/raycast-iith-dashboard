import { Action, ActionPanel, Icon, Keyboard, List } from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import { Authenticated, LogOutAction, useProfile } from "./components/Authenticated";
import { AuthError, OffCampusError } from "./lib/api";
import { showError } from "./lib/errors";
import { FeePage, FeeView, feesPage, historyPage, loadFees } from "./lib/fees";
import { api } from "./lib/session";

export default function Command() {
  return (
    <Authenticated>
      <Fees />
    </Authenticated>
  );
}

function Fees() {
  const { roll } = useProfile();
  const [view, setView] = useState<FeeView>("fees");
  const [attempt, setAttempt] = useState(0);
  return (
    <Records
      key={roll + view + attempt}
      refresh={() => setAttempt((n) => n + 1)}
      roll={roll}
      view={view}
      changeView={setView}
    />
  );
}

function Records({
  roll,
  view,
  changeView,
  refresh,
}: {
  refresh: () => void;
  roll: string;
  view: FeeView;
  changeView: (view: FeeView) => void;
}) {
  const history = view === "history";
  const [page, setPage] = useState<FeePage>();
  const [failed, setFailed] = useState(false);
  // One request per mounted view, even if React replays the effect. Never persist financial records.
  const pending = useRef<Promise<FeePage> | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (pending.current) return;
    pending.current = loadFees(api(roll), view);
    pending.current
      .then((result) => {
        if (mounted.current) setPage(result);
      })
      .catch((error) => {
        if (!mounted.current) return;
        const heading = history ? "Unable to Load Transactions" : "Unable to Load Fees";
        const safe =
          error instanceof AuthError || error instanceof OffCampusError
            ? error
            : new Error("Check Pulse or try again later.");
        setFailed(true);
        setPage({ heading, rows: [], notice: safe.message });
        void showError(heading, safe, () => {
          if (mounted.current) refresh();
        });
      });
  }, [roll, view, refresh]);

  function actions(receipt?: string, settled = false) {
    const fees = <Action.OpenInBrowser title="Open Fee Page in Pulse" url={feesPage} />;
    const transactions = <Action.OpenInBrowser title="Open Transaction History in Pulse" url={historyPage} />;
    return (
      <ActionPanel>
        {failed && <Action title="Retry" icon={Icon.ArrowClockwise} onAction={refresh} />}
        {!history && (settled || page?.rows.length === 0) && (
          <Action title="View Transaction History" icon={Icon.Clock} onAction={() => changeView("history")} />
        )}
        {receipt && <Action.OpenInBrowser title="Open Receipt in Pulse" url={receipt} />}
        {history || settled ? transactions : fees}
        {history || settled ? fees : transactions}
        {!failed && (
          <Action
            title="Refresh"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={refresh}
          />
        )}
        <ActionPanel.Section>
          <LogOutAction />
        </ActionPanel.Section>
      </ActionPanel>
    );
  }

  return (
    <List
      isLoading={!page}
      isShowingDetail={!!page?.rows.length}
      searchBarPlaceholder={
        history ? "Search transactions by date, ID or status" : "Search fees by period, demand or status"
      }
      searchBarAccessory={
        <List.Dropdown
          tooltip="View"
          value={view}
          onChange={(value) => changeView(value === "history" ? "history" : "fees")}
        >
          <List.Dropdown.Item title="Fees" value="fees" />
          <List.Dropdown.Item title="Transaction History" value="history" />
        </List.Dropdown>
      }
    >
      {page && (
        <List.EmptyView
          title={
            page.rows.length
              ? "No Results"
              : page.notice
                ? page.heading
                : history
                  ? "No Hostel or Mess Transactions Listed"
                  : "No Hostel or Mess Charges Listed"
          }
          description={
            page.rows.length
              ? undefined
              : (page.notice ??
                (history
                  ? "Pulse returned no hostel or mess payments. Older receipts may be held elsewhere."
                  : page.heading))
          }
          actions={actions()}
        />
      )}
      {page && (
        <List.Section title={page.heading} subtitle={page.notice}>
          {page.rows.map((row, index) => (
            <List.Item
              key={index}
              title={row.title}
              subtitle={row.status}
              keywords={[row.status, ...row.fields.map(([, value]) => value)]}
              detail={
                <List.Item.Detail
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label title="Status" text={row.status} />
                      {row.fields.map(([title, text]) => (
                        <List.Item.Detail.Metadata.Label key={title} title={title} text={text} />
                      ))}
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={actions(row.receipt, row.settled)}
            />
          ))}
        </List.Section>
      )}
    </List>
  );
}

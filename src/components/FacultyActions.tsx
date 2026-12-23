import { Action, ActionPanel, Icon } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { facultyDirectoryUrl, findFaculty, loadFacultyDirectory, scholarSearchUrl } from "../lib/faculty";

/** Profile and research links for a course's instructors, from the public IITH faculty directory. */
export function FacultyActions({ people }: { people: string[] }) {
  const { data: directory } = useCachedPromise(loadFacultyDirectory, [], {
    execute: people.length > 0,
    keepPreviousData: true,
    // The directory only adds profile links: offline, the actions fall back to a search, so stay quiet.
    onError: () => undefined,
  });
  if (people.length === 0) return null;

  const single = people.length === 1;
  return (
    <ActionPanel.Section title="Faculty">
      {people.map((name) => {
        const profile = directory ? findFaculty(name, directory) : undefined;
        return profile ? (
          <Action.OpenInBrowser
            key={`profile-${name}`}
            title={single ? "Open Faculty Profile" : `Open ${name}'s Profile`}
            icon={Icon.Person}
            url={profile.url}
          />
        ) : null;
      })}
      {people.map((name) => (
        <Action.OpenInBrowser
          key={`scholar-${name}`}
          title={single ? "Search Research on Google Scholar" : `Search ${name} on Google Scholar`}
          icon={Icon.MagnifyingGlass}
          url={scholarSearchUrl(name)}
        />
      ))}
      {directory && people.some((name) => !findFaculty(name, directory)) && (
        <Action.OpenInBrowser title="Open Faculty Directory" icon={Icon.TwoPeople} url={facultyDirectoryUrl} />
      )}
    </ActionPanel.Section>
  );
}

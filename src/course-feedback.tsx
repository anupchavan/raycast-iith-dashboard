import { LaunchProps } from "@raycast/api";
import { Authenticated } from "./components/Authenticated";
import { CourseFeedbackView } from "./components/CourseFeedbackView";

type FeedbackLaunchContext = { period?: string };

export default function Command(props: LaunchProps<{ launchContext?: FeedbackLaunchContext }>) {
  return (
    <Authenticated>
      <CourseFeedbackView initialPeriod={props.launchContext?.period} />
    </Authenticated>
  );
}

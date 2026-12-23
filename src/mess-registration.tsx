import { Authenticated } from "./components/Authenticated";
import { MessRegistrationView } from "./components/MessRegistrationView";

export default function Command() {
  return (
    <Authenticated>
      <MessRegistrationView />
    </Authenticated>
  );
}

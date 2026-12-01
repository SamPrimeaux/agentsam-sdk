import type { ReactNode } from "react";
import { useCurrentUserState } from "./use-current-user";

/** Keep the shared identity subscription alive without adding global layout chrome. */
export function AuthProvider({ children }: { children: ReactNode }) {
  useCurrentUserState();
  return <>{children}</>;
}

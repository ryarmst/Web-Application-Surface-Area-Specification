import { userInfo } from "node:os";

/** Who a change is recorded for by default: the user running the command. A container's user may have no name. */
export function defaultActor(): string | undefined {
  try {
    return userInfo().username || undefined;
  } catch {
    return process.env.USER || process.env.USERNAME || undefined;
  }
}

import { msg, useGT } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import { useStableCallback } from "../../hooks/useStableCallback";
import { type EnvironmentId } from "@t3tools/contracts";
import { type EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { WifiOffIcon } from "lucide-react";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { environmentCatalog } from "../../connection/catalog";
import { ConnectionDiagnosisHeadline } from "../settings/ConnectionDiagnosisDetails";
import { useEnvironmentStateHeldFor } from "../../hooks/useEnvironmentDisconnectDelay";
import { type EnvironmentPresentation } from "../../state/environments";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { ENVIRONMENT_RECONNECT_WARNING_GRACE_MS } from "../ChatView.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

export type EnvironmentUnavailableState = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: EnvironmentConnectionPresentation;
};

interface SystemComposerBannersInput {
  readonly activeEnvironment: EnvironmentPresentation | null;
  readonly activeEnvironmentUnavailableState: EnvironmentUnavailableState | null;
}

export function useSystemComposerBanners(input: SystemComposerBannersInput) {
  const { activeEnvironment, activeEnvironmentUnavailableState } = input;
  const gt = useGT();
  const retryEnvironment = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const activeEnvironmentConnectionPhase = activeEnvironment?.connection.phase ?? "available";
  const activeReconnectingEnvironmentId =
    activeEnvironmentConnectionPhase === "connecting" ||
    activeEnvironmentConnectionPhase === "reconnecting"
      ? (activeEnvironment?.environmentId ?? null)
      : null;
  // Each reconnect attempt gets its own grace period, including a later one to
  // the same environment.
  const reconnectWarningGraceElapsed = useEnvironmentStateHeldFor(
    activeReconnectingEnvironmentId,
    ENVIRONMENT_RECONNECT_WARNING_GRACE_MS,
  );
  const handleReconnectActiveEnvironment = async (environmentId: EnvironmentId) => {
    const result = await retryEnvironment(environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not reconnect environment")),
          description: thrownErrorMessage(error, m) ?? m(msg("Failed to reconnect.")),
        }),
      );
    }
  };
  const handleReconnectActiveEnvironmentStable = useStableCallback(
    handleReconnectActiveEnvironment,
  );
  if (activeEnvironmentUnavailableState === null) return [];
  const { connection, environmentId, label } = activeEnvironmentUnavailableState;
  const reconnecting = connection.phase === "connecting" || connection.phase === "reconnecting";
  if (reconnecting && !reconnectWarningGraceElapsed) return [];

  return [
    {
      id: `environment-unavailable:${environmentId}`,
      variant: connection.phase === "error" ? "error" : "warning",
      group: "environment",
      icon: <WifiOffIcon />,
      title: reconnecting
        ? gt`${{ environment: label }} is reconnecting`
        : gt`${{ environment: label }} is offline`,
      description: activeEnvironment ? (
        <ConnectionDiagnosisHeadline environment={activeEnvironment} />
      ) : undefined,
      actions:
        connection.phase !== "connecting" ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void handleReconnectActiveEnvironmentStable(environmentId)}
          >
            {reconnecting ? gt`Retry now` : gt`Reconnect`}
          </Button>
        ) : undefined,
    },
  ] satisfies ComposerBannerStackItem[];
}

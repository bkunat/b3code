import { startFileDrag } from "./methods/fileDrag.ts";
import * as Effect from "effect/Effect";

import { receiveProviderAuthCallback, cancelProviderAuthCallback } from "./methods/providerAuth.ts";
import {
  appleSpeechAvailable,
  appleSpeechPrepare,
  appleSpeechTranscribe,
} from "./methods/appleSpeech.ts";
import * as DesktopIpc from "./DesktopIpc.ts";
import { installNotificationBadge } from "./methods/notificationBadge.ts";
import { getClientSettings, setClientSettings } from "./methods/clientSettings.ts";
import { getHostEnvironmentId, getLocalEnvironmentEnabled } from "./methods/localEnvironment.ts";
import { getAdvertisedEndpoints, getServerExposureState } from "./methods/serverExposure.ts";
import { getUpdateState } from "./methods/updates.ts";
import {
  getAppBranding,
  getDatabaseMigrationProgress,
  getLocalEnvironmentBootstraps,
  getLocalEnvironmentBearerToken,
  getSystemLocale,
  getPreferredSystemLanguages,
  getPrimaryPasteEnabled,
  getWindowFullscreenState,
  openExternal,
  readMedia,
  restartAudioService,
  pasteAsText,
  revealWindow,
  pickFolder,
  pickProjectFavicon,
  pickThemeFiles,
  setTheme,
  syncHtmlFullscreen,
  showContextMenu,
} from "./methods/window.ts";
import {
  acknowledgeSnapShot,
  checkSnapShotShortcut,
  dismissSnapShotAnimation,
  getSnapShotState,
  setupSnapShot,
  previewSnapShotConfig,
  applySnapShotConfig,
  listPendingSnapShots,
  readSnapShot,
  requestSnapShotPermissions,
  setSnapShotAnimationDestination,
  setSnapShotShortcutSuppressed,
} from "./methods/snapShot.ts";
import * as PreviewIpc from "./methods/preview.ts";
import * as WebLinksIpc from "./methods/webLinks.ts";
import {
  completeLegacyLocalStorage,
  takeLegacyLocalStorage,
} from "./methods/legacyLocalStorage.ts";

export const installDesktopIpcHandlers = Effect.fn("desktop.ipc.installHandlers")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* installNotificationBadge();
  yield* PreviewIpc.installPreviewEventForwarding();

  yield* ipc.handle(WebLinksIpc.setReady);

  yield* ipc.handleSync(takeLegacyLocalStorage);
  yield* ipc.handle(completeLegacyLocalStorage);
  yield* ipc.handleSync(getAppBranding);
  yield* ipc.handle(getDatabaseMigrationProgress);
  yield* ipc.handleSync(getSystemLocale);
  yield* ipc.handleSync(getPreferredSystemLanguages);
  yield* ipc.handleSync(getPrimaryPasteEnabled);
  yield* ipc.handleSync(getWindowFullscreenState);
  yield* ipc.handleSync(getLocalEnvironmentBootstraps);
  yield* ipc.handleSync(getLocalEnvironmentEnabled);
  yield* ipc.handle(getHostEnvironmentId);
  yield* ipc.handle(getLocalEnvironmentBearerToken);

  yield* ipc.handle(startFileDrag);
  yield* ipc.handle(restartAudioService);
  yield* ipc.handle(getClientSettings);
  yield* ipc.handle(setClientSettings);
  yield* ipc.handle(getSnapShotState);
  yield* ipc.handle(setupSnapShot);
  yield* ipc.handle(previewSnapShotConfig);
  yield* ipc.handle(applySnapShotConfig);
  yield* ipc.handle(requestSnapShotPermissions);
  yield* ipc.handle(checkSnapShotShortcut);
  yield* ipc.handle(setSnapShotShortcutSuppressed);
  yield* ipc.handle(listPendingSnapShots);
  yield* ipc.handle(readSnapShot);
  yield* ipc.handle(setSnapShotAnimationDestination);
  yield* ipc.handle(dismissSnapShotAnimation);
  yield* ipc.handle(acknowledgeSnapShot);

  yield* ipc.handle(getServerExposureState);
  yield* ipc.handle(getAdvertisedEndpoints);

  yield* ipc.handle(pickFolder);
  yield* ipc.handle(pickProjectFavicon);
  yield* ipc.handle(pickThemeFiles);
  yield* ipc.handle(setTheme);
  yield* ipc.handle(showContextMenu);
  yield* ipc.handle(openExternal);
  yield* ipc.handle(readMedia);
  yield* ipc.handle(receiveProviderAuthCallback);
  yield* ipc.handle(cancelProviderAuthCallback);
  yield* ipc.handle(appleSpeechAvailable);
  yield* ipc.handle(appleSpeechPrepare);
  yield* ipc.handle(appleSpeechTranscribe);
  yield* ipc.handle(pasteAsText);
  yield* ipc.handle(revealWindow);
  yield* ipc.handle(syncHtmlFullscreen);
  yield* ipc.handle(getUpdateState);
  for (const previewMethod of PreviewIpc.methods) {
    // Explicit types preserve the error/service union of these heterogeneous preview methods.
    yield* ipc.handle<
      Effect.Error<ReturnType<(typeof PreviewIpc.methods)[number]["handler"]>>,
      Effect.Services<ReturnType<(typeof PreviewIpc.methods)[number]["handler"]>>
    >(previewMethod);
  }
});

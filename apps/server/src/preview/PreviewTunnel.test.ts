import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerSettingsService } from "../serverSettings.ts";
import * as PreviewTunnel from "./PreviewTunnel.ts";

it.effect("refuses a tunnel even when the saved setting enables it", () =>
  Effect.gen(function* () {
    const tunnel = yield* PreviewTunnel.PreviewTunnel;
    const error = yield* tunnel.connect({ port: 8080, servedPort: 3000 }).pipe(Effect.flip);
    expect(error._tag).toBe("PreviewTunnelDisabledError");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        PreviewTunnel.layer,
        ServerSettingsService.layerTest({ enablePreviewTunnel: true }),
      ),
    ),
  ),
);

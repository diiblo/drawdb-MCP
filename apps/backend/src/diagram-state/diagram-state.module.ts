import { Module } from "@nestjs/common";

import { DiagramStateService } from "./diagram-state.service";
import { DIAGRAM_STATE_STORE } from "./diagram-state.store";
import type { DiagramStateStore } from "./diagram-state.store";
import { FileDiagramStateStore } from "./file-diagram-state.store";
import { InMemoryDiagramStateStore } from "./in-memory-diagram-state.store";

export function createDiagramStateStore(
  filePath: string | undefined = process.env.DIAGRAM_STATE_FILE,
): DiagramStateStore {
  const trimmed = filePath?.trim();
  return trimmed
    ? new FileDiagramStateStore(trimmed)
    : new InMemoryDiagramStateStore();
}

/**
 * The backend's diagram state layer.
 *
 * Binds {@link FileDiagramStateStore} when `DIAGRAM_STATE_FILE` is set, and
 * falls back to {@link InMemoryDiagramStateStore} otherwise.
 *
 * Only `DiagramStateService` is exported. The store binding stays PRIVATE on
 * purpose: the service is the single writer, and a second injector of the
 * store would be able to write behind the queue's back, which is exactly the
 * failure mode the queue exists to prevent.
 *
 * Imported by `AppModule` (boot + restore), by the `OrpcWsModule` factory (to
 * resolve the service for the GUI-facing router) and by
 * `McpPrimitivesDrawDBModule` (every tool reads or writes through it). Static
 * module, so all three resolve the same singleton.
 */
@Module({
  providers: [
    {
      provide: DIAGRAM_STATE_STORE,
      useFactory: () => createDiagramStateStore(),
    },
    DiagramStateService,
  ],
  exports: [DiagramStateService],
})
export class DiagramStateModule {}

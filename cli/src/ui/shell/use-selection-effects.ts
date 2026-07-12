/**
 * File: cli/src/ui/shell/use-selection-effects.ts
 * Purpose: React effects for the unified shell selection flow: lazy source
 *   catalog loading and selected source materialization.
 * Consumers: cli/src/ui/shell/use-selection-flow.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import React from 'react';
import * as p from '@clack/prompts';
import {
  ensureManagedClone,
  latestReleaseTag,
  listRefs,
  managedClonePath,
  materializeSourceRef,
  type RefCatalog,
  type SourceRef,
} from '../../../../backend/src/build/source-ref.js';
import type { StackAction } from './selection-helpers.js';
import type { FlowState } from './selection-types.js';
import type { Screen } from './screen-stack.js';

const menuScreen = { kind: 'menu' } as const;

export function useSourceMaterialization({
  topKind,
  sourceRef,
  dispatch,
  setMaterialized,
}: {
  readonly topKind: Screen['kind'];
  readonly sourceRef: FlowState['sourceRef'];
  readonly dispatch: React.Dispatch<StackAction>;
  readonly setMaterialized: React.Dispatch<React.SetStateAction<{ ref: SourceRef; path: string } | null>>;
}): void {
  // Materialize the chosen sourceRef's real repo path for the confirm summary
  // (mirrors wizard.confirmDeploy's `await materializeSourceRef(sourceRef)`).
  React.useEffect(() => {
    if (topKind !== 'confirm' || !sourceRef) return;
    let cancelled = false;
    const ref = sourceRef;
    void materializeSourceRef(ref)
      .then((path) => {
        if (!cancelled) setMaterialized({ ref, path });
      })
      .catch((err: unknown) => {
        // materializeSourceRef can reject (e.g. `git worktree add` fails on a
        // partial/corrupt worktree). Don't let the rejection escape and crash
        // the process — surface it and return to the menu.
        if (cancelled) return;
        p.log.error(`Could not materialize source ref: ${err instanceof Error ? err.message : String(err)}`);
        dispatch({ kind: 'replace', screen: menuScreen });
      });
    return () => {
      cancelled = true;
    };
  }, [topKind, sourceRef, dispatch, setMaterialized]);
}

export function useRefCatalogLoader({
  topKind,
  catalog,
  usingLocalOverride,
  dispatch,
  setCatalog,
  setLatestRelease,
}: {
  readonly topKind: Screen['kind'];
  readonly catalog: RefCatalog | null;
  readonly usingLocalOverride: boolean;
  readonly dispatch: React.Dispatch<StackAction>;
  readonly setCatalog: React.Dispatch<React.SetStateAction<RefCatalog | null>>;
  readonly setLatestRelease: React.Dispatch<React.SetStateAction<string | null>>;
}): void {
  // Lazily fetch the ref catalog the first time a sourceRef screen is needed
  // (mirrors index.ts's resolveActionSourceRef: ensureManagedClone + listRefs).
  React.useEffect(() => {
    if (topKind !== 'sourceRef' || catalog || usingLocalOverride) return;
    let cancelled = false;
    void (async () => {
      // readAccessToken() throws if UNITSYNC_READ_TOKEN is unset; ensureManagedClone/
      // listRefs reject on network/git failure. Catch here so the effect's promise
      // never rejects unhandled (which would crash the process on Node >=22) — on
      // failure surface the message and drop back to the menu.
      try {
        await ensureManagedClone();
        const nextCatalog = await listRefs(managedClonePath());
        if (cancelled) return;
        setCatalog(nextCatalog);
        setLatestRelease(latestReleaseTag(nextCatalog.releaseTags));
      } catch (err) {
        if (cancelled) return;
        p.log.error(`Could not load ref catalog: ${err instanceof Error ? err.message : String(err)}`);
        dispatch({ kind: 'replace', screen: menuScreen });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [topKind, catalog, usingLocalOverride, dispatch, setCatalog, setLatestRelease]);
}

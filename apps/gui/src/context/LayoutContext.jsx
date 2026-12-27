import { createContext, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { queryConfig } from "../utils/queryConfig";
import { isEditable } from "../sync/syncStatus";
import useSyncStatus from "../sync/useSyncStatus";

export const LayoutContext = createContext(null);

const defaultLayout = {
  header: true,
  sidebar: true,
  issues: true,
  toolbar: true,
  dbmlEditor: false,
  readOnly: false,
};

export default function LayoutContextProvider({ children }) {
  const [searchParams] = useSearchParams();

  const hideHeaderParam = searchParams.get(queryConfig.hideHeader.key);
  const hideSidebarParam = searchParams.get(queryConfig.hideSidebar.key);
  const hideToolbarParam = searchParams.get(queryConfig.hideToolbar.key);

  const [layout, setLayout] = useState({
    ...defaultLayout,
    header: queryConfig.hideHeader.isActive(hideHeaderParam)
      ? false
      : defaultLayout.header,
    sidebar: queryConfig.hideSidebar.isActive(hideSidebarParam)
      ? false
      : defaultLayout.sidebar,
    toolbar: queryConfig.hideToolbar.isActive(hideToolbarParam)
      ? false
      : defaultLayout.toolbar,
  });

  const effectiveLayout = {
    ...layout,
    header: queryConfig.hideHeader.isForced(hideHeaderParam)
      ? false
      : layout.header,
    sidebar: queryConfig.hideSidebar.isForced(hideSidebarParam)
      ? false
      : layout.sidebar,
    toolbar: queryConfig.hideToolbar.isForced(hideToolbarParam)
      ? false
      : layout.toolbar,
  };

  /**
   * `layout.readOnly` is the app's OWN read-only concept - it already switches
   * the whole editor into look-but-don't-touch mode for version viewing, and
   * many call sites disable a button, freeze an input or drop a drag handler
   * on it. The sync status is FOLDED IN here rather than re-checked in every
   * one of those components. The fold is one-way: the raw flag stays the only
   * thing `setLayout` writes, so version viewing can still turn its own
   * read-only off without being able to turn the sync gate off with it.
   *
   * This is the AFFORDANCE layer. The load-bearing one is the guard on the
   * entity contexts (../sync/editGuard.js).
   */
  const editable = isEditable(useSyncStatus());
  const value = useMemo(
    () => ({
      layout: editable
        ? effectiveLayout
        : { ...effectiveLayout, readOnly: true },
      setLayout,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, editable, hideHeaderParam, hideSidebarParam, hideToolbarParam],
  );

  return (
    <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>
  );
}

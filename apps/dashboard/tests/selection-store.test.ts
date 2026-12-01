import "./setup";
import { describe, test, expect, beforeEach } from "bun:test";

import { useSelectionStore } from "../src/state/selection-store";

/**
 * Spec §12.3 selection invariants, straight against the store:
 * per-account+view keys, idempotent adds, explicit replace, no bleed.
 */
describe("selection store", () => {
  beforeEach(() => {
    useSelectionStore.setState({ byKey: {} });
  });

  test("toggle adds then removes", () => {
    const s = useSelectionStore.getState();
    s.toggle("acc1", "followers", "p1");
    expect(useSelectionStore.getState().ids("acc1", "followers")).toEqual(["p1"]);
    useSelectionStore.getState().toggle("acc1", "followers", "p1");
    expect(useSelectionStore.getState().ids("acc1", "followers")).toEqual([]);
  });

  test("selectMany is idempotent", () => {
    const s = useSelectionStore.getState();
    s.selectMany("acc1", "followers", ["p1", "p2"]);
    s.selectMany("acc1", "followers", ["p2", "p3"]);
    expect(useSelectionStore.getState().ids("acc1", "followers")).toEqual(["p1", "p2", "p3"]);
  });

  test("selections never bleed across accounts or views", () => {
    useSelectionStore.getState().toggle("acc1", "followers", "p1");
    const s = useSelectionStore.getState();
    expect(s.ids("acc2", "followers")).toEqual([]);
    expect(s.ids("acc1", "fans")).toEqual([]);
  });

  test("replace swaps the whole selection; clear empties one view only", () => {
    const s = useSelectionStore.getState();
    s.selectMany("acc1", "followers", ["p1", "p2", "p3"]);
    s.toggle("acc1", "fans", "p9");
    useSelectionStore.getState().replace("acc1", "followers", ["p2"]);
    expect(useSelectionStore.getState().ids("acc1", "followers")).toEqual(["p2"]);
    useSelectionStore.getState().clear("acc1", "followers");
    expect(useSelectionStore.getState().ids("acc1", "followers")).toEqual([]);
    expect(useSelectionStore.getState().ids("acc1", "fans")).toEqual(["p9"]);
  });

  test("clearAccount wipes every view of one account, keeps others", () => {
    const s = useSelectionStore.getState();
    s.toggle("acc1", "followers", "p1");
    s.toggle("acc1", "fans", "p2");
    s.toggle("acc2", "followers", "p3");
    useSelectionStore.getState().clearAccount("acc1");
    expect(useSelectionStore.getState().ids("acc1", "followers")).toEqual([]);
    expect(useSelectionStore.getState().ids("acc1", "fans")).toEqual([]);
    expect(useSelectionStore.getState().ids("acc2", "followers")).toEqual(["p3"]);
  });
});

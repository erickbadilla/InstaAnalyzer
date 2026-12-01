import { describe, expect, test } from "bun:test";
import { mergeProfileObservation } from "../src/profile";

describe("mergeProfileObservation", () => {
  test("creates a profile from a first observation", () => {
    const profile = mergeProfileObservation(null, {
      id: "ig:42",
      username: "john.doe",
      displayName: "John Doe",
      isPrivate: true,
    });
    expect(profile.id).toBe("ig:42");
    expect(profile.username).toBe("john.doe");
    expect(profile.displayName).toBe("John Doe");
    expect(profile.isPrivate).toBe(true);
    expect(profile.profilePicUrl).toBeNull();
    expect(profile.lastSeenAt).not.toBeNull();
  });

  test("replaces username on rename but keeps richer metadata", () => {
    const existing = mergeProfileObservation(null, {
      id: "ig:42",
      username: "john.doe",
      displayName: "John Doe",
      profilePicUrl: "https://example.com/pic.jpg",
      isPrivate: true,
    });
    const renamed = mergeProfileObservation(existing, {
      id: "ig:42",
      username: "new_name",
      // no displayName/pic this time — must not wipe them
    });
    expect(renamed.username).toBe("new_name");
    expect(renamed.displayName).toBe("John Doe");
    expect(renamed.profilePicUrl).toBe("https://example.com/pic.jpg");
    expect(renamed.isPrivate).toBe(true);
  });

  test("non-null observations override previous values", () => {
    const existing = mergeProfileObservation(null, {
      id: "un:abc",
      username: "abc",
      displayName: "Old Name",
    });
    const updated = mergeProfileObservation(existing, {
      id: "un:abc",
      username: "abc",
      displayName: "New Name",
    });
    expect(updated.displayName).toBe("New Name");
  });

  test("keeps the profile id stable across observations", () => {
    const existing = mergeProfileObservation(null, { id: "ig:42", username: "a" });
    const updated = mergeProfileObservation(existing, { id: "ig:42", username: "b" });
    expect(updated.id).toBe("ig:42");
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  createEntryCoordinator,
  type EntryCoordinatorPort,
  type EntrySeed,
} from "../src/host/stash/entry-coordinator";
import type { EntrySnapshot } from "../src/viewer/session";

function createSeed(overrides: Partial<EntrySeed> = {}): EntrySeed {
  return {
    listId: "list-1",
    kind: "images",
    variables: {
      filter: { page: 1, per_page: 50 },
      image_filter: {},
    },
    totalCount: 1,
    images: [{ id: "image-1", paths: {} }],
    imageId: "image-1",
    ...overrides,
  };
}

function createPort(
  overrides: Partial<EntryCoordinatorPort> = {},
): EntryCoordinatorPort {
  return {
    getCurrentEntry: () => null,
    open: () => ({ status: "accepted" }),
    refresh: () => "accepted",
    closeEntry: () => {},
    ...overrides,
  };
}

describe("entry coordinator", () => {
  it("constructs a valid EntrySnapshot and treats accepted and ignored as handled", () => {
    const open = vi.fn((_entry: EntrySnapshot, _imageId: string) => ({
      status: "ignored" as const,
    }));
    const coordinator = createEntryCoordinator(createPort({ open }));

    expect(coordinator.open(createSeed())).toBe("ignored");
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        listId: "list-1",
        generation: 1,
        kind: "images",
        images: [{ id: "image-1", paths: {} }],
      }),
      "image-1",
    );
  });

  it("falls back exactly once for invalid seeds and invalid opens", () => {
    const fallback = vi.fn();
    const coordinator = createEntryCoordinator(
      createPort({ open: () => ({ status: "invalid" }) }),
    );

    expect(coordinator.open(createSeed({ targetPosition: 0 }), fallback)).toBe(
      "invalid",
    );
    expect(fallback).toHaveBeenCalledTimes(1);

    fallback.mockClear();
    expect(coordinator.open(createSeed(), fallback)).toBe("invalid");
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("ignores stale lifetime callbacks without invoking native fallback", () => {
    const open = vi.fn(() => ({ status: "accepted" as const }));
    const fallback = vi.fn();
    const coordinator = createEntryCoordinator(createPort({ open }));
    const lifetime = coordinator.register("list-1");
    lifetime.close();

    expect(coordinator.open(createSeed({ lifetime }), fallback)).toBe(
      "ignored",
    );
    expect(open).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
  });

  it("activates and closes a source lifetime once", () => {
    const closeEntry = vi.fn();
    const coordinator = createEntryCoordinator(createPort({ closeEntry }));
    const lifetime = coordinator.register("list-2");

    lifetime.close();
    expect(lifetime.active).toBe(false);
    expect(closeEntry).toHaveBeenCalledTimes(1);

    lifetime.activate();
    expect(lifetime.active).toBe(true);
    lifetime.close();
    expect(closeEntry).toHaveBeenCalledTimes(2);
  });

  it("maps registered adapter events and uses the same fallback rules", () => {
    const open = vi.fn(() => ({ status: "accepted" as const }));
    const fallback = vi.fn();
    const coordinator = createEntryCoordinator(createPort({ open }));
    const adapter = coordinator.registerAdapter<{ id: string }>({
      toSeed: ({ id }) => createSeed({ imageId: id }),
      fallback,
    });

    expect(adapter.open({ id: "image-2" })).toBe("accepted");
    expect(open).toHaveBeenCalledWith(expect.any(Object), "image-2");
    expect(fallback).not.toHaveBeenCalled();
  });

  it("passes a valid refresh through and rejects an invalid seed", () => {
    const refresh = vi.fn(() => "accepted" as const);
    const coordinator = createEntryCoordinator(createPort({ refresh }));

    expect(coordinator.refresh(createSeed(), "revision-1")).toBe("accepted");
    expect(refresh).toHaveBeenCalledWith(expect.any(Object), "revision-1");
    expect(
      coordinator.refresh(createSeed({ variables: null as never }), "bad"),
    ).toBe("invalid");
    expect(
      coordinator.refresh(createSeed({ images: null as never }), "bad-images"),
    ).toBe("invalid");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

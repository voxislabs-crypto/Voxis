import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn((_req, _res, next) => next()),
  handlers: {
    approveVisualObservationHandler: vi.fn(),
    deleteVisualObservationHandler: vi.fn(),
    draftVisualObservationHandler: vi.fn(),
    listVisualObservationsHandler: vi.fn(),
    deleteSelfVisualIdentityHandler: vi.fn(),
    enrollSelfVisualIdentityHandler: vi.fn(),
    listSelfVisualIdentityHandler: vi.fn(),
    recordAutomaticVisualEventHandler: vi.fn(),
    storeVisionMediaHandler: vi.fn(),
    persistVisionObservationHandler: vi.fn(),
    captureVisionObservationHandler: vi.fn(),
  },
}));

vi.mock("../middleware/requireAuth.js", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("../controllers/visualMemoryController.js", () => mocks.handlers);

const { default: router } = await import("../routes/visualMemoryRoutes.js");

describe("visual memory routes", () => {
  it("requires authentication on draft, approval, listing, and deletion routes", () => {
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => ({
        path: layer.route.path,
        method: Object.keys(layer.route.methods)[0],
        handlers: layer.route.stack.map((item) => item.handle),
      }));

    expect(routes).toHaveLength(11);
    for (const route of routes) {
      expect(route.handlers[0]).toBe(mocks.requireAuth);
    }
    expect(routes).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: "get", path: "/observations" }),
      expect.objectContaining({ method: "post", path: "/draft" }),
      expect.objectContaining({ method: "post", path: "/approve" }),
      expect.objectContaining({ method: "delete", path: "/observations/:id" }),
      expect.objectContaining({ method: "get", path: "/identity" }),
      expect.objectContaining({ method: "post", path: "/identity/enroll" }),
      expect.objectContaining({ method: "delete", path: "/identity" }),
      expect.objectContaining({ method: "post", path: "/events" }),
      expect.objectContaining({ method: "post", path: "/media" }),
      expect.objectContaining({ method: "post", path: "/observations/structured" }),
      expect.objectContaining({ method: "post", path: "/capture" }),
    ]));
  });
});

export const DELIVERY_GENERATION_STATES = Object.freeze([
  "generating",
  "completed",
  "cancelled",
  "failed",
  "aborted",
]);

export function createDeliveryCoordinator({
  generationStatus = "generating",
  deliveryStatus = "pending",
} = {}) {
  if (!DELIVERY_GENERATION_STATES.includes(generationStatus)) {
    throw new TypeError(`Unknown delivery generation state: ${generationStatus}`);
  }
  return Object.freeze({ generationStatus, deliveryStatus });
}

export function resolveDeliveryLifecycle({
  generationStatus = "generating",
  deliveryStatus = "pending",
  deliveredCount = null,
  expectedCount = null,
  reason = null,
} = {}) {
  if (!DELIVERY_GENERATION_STATES.includes(generationStatus)) {
    throw new TypeError(`Unknown delivery generation state: ${generationStatus}`);
  }

  let resolvedGeneration = generationStatus;
  let resolvedDelivery = deliveryStatus;

  if (generationStatus === "completed") {
    if (expectedCount != null && deliveredCount != null) {
      if (expectedCount > 0 && deliveredCount < expectedCount) {
        resolvedDelivery = "partially_delivered";
      } else if (expectedCount > 0 && deliveredCount >= expectedCount) {
        resolvedDelivery = "completed";
      } else {
        resolvedDelivery = "completed";
      }
    } else if (deliveryStatus === "pending") {
      resolvedDelivery = "completed";
    }
  } else if (generationStatus === "cancelled") {
    resolvedDelivery = reason === "interrupted" ? "interrupted" : "cancelled";
  } else if (generationStatus === "failed") {
    resolvedDelivery = "failed";
  } else if (generationStatus === "aborted") {
    resolvedDelivery = "aborted";
  }

  return Object.freeze({
    generationStatus: resolvedGeneration,
    deliveryStatus: resolvedDelivery,
  });
}

export function transitionDeliveryCoordinator(coordinator, nextState) {
  return resolveDeliveryLifecycle({
    generationStatus: nextState.generationStatus,
    deliveryStatus: nextState.deliveryStatus,
    deliveredCount: nextState.deliveredCount,
    expectedCount: nextState.expectedCount,
    reason: nextState.reason,
  });
}

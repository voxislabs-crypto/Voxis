import assert from "node:assert/strict";
import test from "node:test";
import {
  getModelVisionCategory,
  groupModelsByVisionCapability,
} from "../llmModelCapabilities.js";

test("classifies models from explicit image modalities and vision flags", () => {
  assert.equal(getModelVisionCategory({ inputModalities: ["text", "image"] }), "vision");
  assert.equal(getModelVisionCategory({ inputModalities: ["text", "image_url"] }), "vision");
  assert.equal(getModelVisionCategory({ supportsVision: true }), "vision");
  assert.equal(getModelVisionCategory({ inputModalities: ["text"] }), "text");
  assert.equal(getModelVisionCategory({ supportsVision: false }), "text");
  assert.equal(getModelVisionCategory({}), "unknown");
});

test("groups every model once and treats contradictory capability metadata as unknown", () => {
  const groups = groupModelsByVisionCapability([
    { id: "vision", inputModalities: ["text", "image"] },
    { id: "text", supportsVision: false },
    { id: "unknown" },
    { id: "conflict", supportsVision: false, inputModalities: ["text", "image"] },
  ]);

  assert.deepEqual(groups.map(({ id, models }) => [id, models.map(({ id: modelId }) => modelId)]), [
    ["vision", ["vision"]],
    ["text", ["text"]],
    ["unknown", ["unknown", "conflict"]],
  ]);
});

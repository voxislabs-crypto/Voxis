import { describe, expect, it } from "vitest";

import {
  GUIDE_PIPER_VOICE,
  buildGuideSpeechRequest,
  guideSpeechText,
  resolveGuidePiperModelPath,
} from "../services/guideVoice.js";

describe("guide piper voice", () => {
  it("speaks with Amy and leaves the action JSON out", () => {
    const spoken = guideSpeechText(
      'Shorter sentences on Ara. Confirm and I will apply it.\n{"action":"update_persona","targetId":23,"shifts":["calmer"]}',
    );
    expect(spoken).toBe("Shorter sentences on Ara. Confirm and I will apply it.");

    const request = buildGuideSpeechRequest(spoken);
    expect(request.voiceProfile.engine).toBe("piper");
    expect(request.voiceProfile.preferredVoice).toBe(GUIDE_PIPER_VOICE);
    expect(request.voiceProfile.rate).toBeLessThan(1);
    expect(request.voiceProfile.piperModelPath).toBe(resolveGuidePiperModelPath());
    expect(request.voiceProfile.piperModelPath.endsWith(`${GUIDE_PIPER_VOICE}.onnx`)).toBe(true);
    expect(request.personality.id).toBe(0);
  });
});

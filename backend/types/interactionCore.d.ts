export interface InteractionCoreContext {
  mode: "genuine" | "mixed" | "scene";
  grounding: string;
  interruptionContext: string | null;
  interactionPolicy: {
    allowVisionQuestion: boolean;
    allowInterruptReconcile: boolean;
    personaFrameOverlaysReality: boolean;
    userIsAlwaysReal: boolean;
    maxCharacterTheatricality: number;
    preferDirectness: boolean;
  };
  constraints: string[];
}

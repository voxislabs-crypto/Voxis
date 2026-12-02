export interface InteractionCoreContext {
  mode: "genuine" | "mixed" | "scene";
  grounding: string;
  interruptionContext: string | null;
  interactionPolicy: {
    allowVisionQuestion: boolean;
    allowInterruptReconcile: boolean;
    maxCharacterTheatricality: number;
    preferDirectness: boolean;
  };
  constraints: string[];
}

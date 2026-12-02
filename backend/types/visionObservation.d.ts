export type VisionEpistemicStatus = "observed" | "inferred" | "unknown";
export type VisionEntityType = "person" | "object" | "animal" | "other";

export interface VisionAttribute {
  key: string;
  value: string;
  status: VisionEpistemicStatus;
  confidence: number;
}

export interface VisionEntity {
  entityId: string;
  type: VisionEntityType;
  label: string;
  attributes: VisionAttribute[];
  confidence: number;
}

export interface VisionAction {
  actorEntityId: string | null;
  action: string;
  targetEntityId: string | null;
  status: VisionEpistemicStatus;
  confidence: number;
}

export interface VisionState {
  subjectEntityId: string | null;
  state: string;
  value: string;
  status: VisionEpistemicStatus;
  confidence: number;
}

export interface VisionRelation {
  subjectEntityId: string | null;
  relation: string;
  objectEntityId: string | null;
  status: VisionEpistemicStatus;
  confidence: number;
}

export interface VisionObservation {
  observationId: string;
  mediaId: string | null;
  timestamp: string;
  sourceType: "vision";
  sceneSummary: string;
  entities: VisionEntity[];
  actions: VisionAction[];
  states: VisionState[];
  relations: VisionRelation[];
  changeType: string;
  relevance: {
    score: number;
    reason: string | null;
    matchedOpenLoops: string[];
    matchedMemoryIds: string[];
  };
  links: Array<Record<string, string>>;
  provenance: Record<string, unknown> & { model: string; generatedAt: string };
  embedding?: number[];
}

export interface InteractionCoreContext {
  mode: "genuine" | "mixed" | "scene";
  grounding: string;
  interactionPolicy: {
    allowVisionQuestion: boolean;
    maxCharacterTheatricality: number;
    preferDirectness: boolean;
  };
  constraints: string[];
}

export interface VisionMediaStore {
  save(dataUrl: string): Promise<{
    id: string;
    storageKey: string;
    mimeType: string;
    byteSize: number;
    sha256: string;
  }>;
  delete(storageKey: string): Promise<void>;
}

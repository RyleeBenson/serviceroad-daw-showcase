export type MainTab = "create" | "library" | "score" | "runtime" | "arena";

export interface Track {
  id: string;
  title: string;
  style: string;
  lyrics: string;
  modelId: string;
  createdAt: string;
  audio: Blob;
  metadata: Record<string, unknown>;
  favorite?: boolean;
}

export interface SavedLyrics {
  id: string;
  title: string;
  text: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlayerTrack {
  id: string;
  title: string;
  url: string;
}

export const MATRIX_IDS = [
  "G01",
  "G02",
  "G03",
  "G04",
  "G05",
  "G06",
  "L01",
  "L02",
  "L03",
  "L04",
  "L05",
  "L06",
  "L07",
  "L08",
  "L09",
  "R01",
  "R02",
  "R03",
  "V01",
  "V02",
  "V03",
  "V04",
  "V05",
  "V06",
  "M01",
  "A01",
  "A02",
  "A03",
  "A04",
  "A05",
  "A06",
  "A07",
  "S01",
  "S02",
  "C01",
  "X01",
  "E01",
  "E02",
  "E03",
  "I01",
  "I02",
  "I03",
  "I04",
  "P01",
  "P02",
  "P03",
  "P04",
  "P05",
] as const;

export type MatrixId = (typeof MATRIX_IDS)[number];
export type MatrixStatus = "implemented" | "partial" | "blocked" | "unknown";

export interface ParityState {
  id: MatrixId;
  status: MatrixStatus;
  summary: string;
  provenance: string;
}

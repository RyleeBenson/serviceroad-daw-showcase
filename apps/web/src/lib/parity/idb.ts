import type { SavedLyrics, Track } from "./types";

export type { SavedLyrics, Track } from "./types";

const DB_NAME = "service-road-library";
const DB_VERSION = 2;
const TRACKS_STORE = "tracks";
const LYRICS_STORE = "lyrics";

export function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TRACKS_STORE)) {
        db.createObjectStore(TRACKS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(LYRICS_STORE)) {
        db.createObjectStore(LYRICS_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function requestResult<T>(db: IDBDatabase, request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => { db.close(); resolve(request.result); };
    request.onerror = () => { db.close(); reject(request.error); };
    const transaction = request.transaction;
    if (transaction) transaction.onabort = () => { db.close(); reject(request.error); };
  });
}

export async function listTracks(): Promise<Track[]> {
  const db = await openLibrary();
  const request = db.transaction(TRACKS_STORE).objectStore(TRACKS_STORE).getAll();
  const tracks = await requestResult(db, request) as Track[];
  return tracks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveTrack(track: Track): Promise<void> {
  const db = await openLibrary();
  await requestResult(db, db.transaction(TRACKS_STORE, "readwrite").objectStore(TRACKS_STORE).put(track));
}

export async function deleteTrack(id: string): Promise<void> {
  const db = await openLibrary();
  await requestResult(db, db.transaction(TRACKS_STORE, "readwrite").objectStore(TRACKS_STORE).delete(id));
}

export async function listLyrics(): Promise<SavedLyrics[]> {
  const db = await openLibrary();
  const request = db.transaction(LYRICS_STORE).objectStore(LYRICS_STORE).getAll();
  const lyrics = await requestResult(db, request) as SavedLyrics[];
  return lyrics.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function saveLyrics(lyrics: SavedLyrics): Promise<void> {
  const db = await openLibrary();
  await requestResult(db, db.transaction(LYRICS_STORE, "readwrite").objectStore(LYRICS_STORE).put(lyrics));
}

export async function deleteLyrics(id: string): Promise<void> {
  const db = await openLibrary();
  await requestResult(db, db.transaction(LYRICS_STORE, "readwrite").objectStore(LYRICS_STORE).delete(id));
}

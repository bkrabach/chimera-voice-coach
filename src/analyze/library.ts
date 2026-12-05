/**
 * The songs Analyze has opened, kept in this browser (IndexedDB) so one can be reopened without
 * choosing the file again, isolating its vocal again (a minute or two) or analysing it again.
 * Nothing leaves the device: this is the browser's own storage for this site, on this machine.
 *
 * Three stores, so listing the songs does not read their audio and a new analysis does not write
 * the audio again: `songs` holds a line per song, `audio` its sound, `tracks` what was read from it.
 */
import type { BodyMix } from "../ui/body.ts";
import type { VoiceTrack } from "./analyze.ts";

/**
 * What a saved analysis was made with. Raise it when `VoiceTrack` changes or what `analyze()`
 * reads into it does: a song saved under an older number is analysed again from its saved audio
 * when it is reopened, instead of showing readings the app no longer makes.
 */
export const TRACK_VERSION = 1;

/** how many songs are kept; opening another forgets the one opened longest ago */
export const MAX_SONGS = 20;

export interface SavedSong {
  id: string;
  name: string;
  /** when it was last opened (ms) */
  opened: number;
  seconds: number;
  /** a full track whose vocal was isolated (the track itself is kept too, to hear it) */
  isolated: boolean;
  /** what it takes in storage, and how much of that is the analysis */
  bytes: number;
  trackBytes?: number;
}

export interface SavedAudio {
  id: string;
  /** the vocal: the file itself, or what the isolator made of it */
  vocal: Blob;
  /** the full track the vocal was isolated from */
  full: Blob | null;
}

export interface SavedTrack {
  id: string;
  track: VoiceTrack;
  /** the body the track's shapes were matched against */
  body: BodyMix;
  version: number;
}

/** The same file opened the same way is the same song. */
export const songId = (file: { name: string; size: number; lastModified: number }, isolate: boolean): string => `${file.name}|${file.size}|${file.lastModified}|${isolate ? "full" : "vocal"}`;

const DB = "chimera-analyze";
const STORES = ["songs", "audio", "tracks"] as const;
type Stores = Record<(typeof STORES)[number], IDBObjectStore>;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("this browser keeps no storage for the site"));
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      for (const name of STORES) r.result.createObjectStore(name, { keyPath: "id" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("the site's storage could not be opened"));
    r.onblocked = () => reject(new Error("the site's storage is in use by another tab"));
  });
}

/** Run `work` in one transaction; resolves with what it returned once the transaction has committed. */
async function tx<T>(mode: IDBTransactionMode, work: (s: Stores) => T): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORES as unknown as string[], mode);
      const out = work({ songs: t.objectStore("songs"), audio: t.objectStore("audio"), tracks: t.objectStore("tracks") });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error ?? new Error("the site's storage refused the change"));
      t.onabort = () => reject(t.error ?? new Error("the site's storage is full"));
    });
  } finally {
    db.close();
  }
}

/** The saved songs, most recently opened first. Empty where there is no storage. */
export async function listSongs(): Promise<SavedSong[]> {
  try {
    const req = await tx("readonly", (s) => s.songs.getAll() as IDBRequest<SavedSong[]>);
    return req.result.sort((a, b) => b.opened - a.opened);
  } catch {
    return [];
  }
}

/** A kept song's sound, and its analysis if one is kept. Null when the song is not kept (any more). */
export async function loadSong(id: string): Promise<{ audio: SavedAudio; track: SavedTrack | null } | null> {
  const r = await tx("readonly", (s) => ({ audio: s.audio.get(id) as IDBRequest<SavedAudio | undefined>, track: s.tracks.get(id) as IDBRequest<SavedTrack | undefined> }));
  return r.audio.result ? { audio: r.audio.result, track: r.track.result ?? null } : null;
}

const trackBytes = (t: VoiceTrack): number => Object.values(t).reduce((n: number, v) => n + (ArrayBuffer.isView(v) ? v.byteLength : 0), 0);

/**
 * Keep a song's analysis, and its sound when `audio` is given (the first time it is opened), and
 * forget the songs beyond `MAX_SONGS` opened longest ago. It goes to the top of the list.
 */
export async function saveSong(name: string, track: SavedTrack, audio: SavedAudio | null): Promise<void> {
  const all = await listSongs();
  const was = all.find((s) => s.id === track.id);
  const sound = audio ? audio.vocal.size + (audio.full?.size ?? 0) : was ? was.bytes - (was.trackBytes ?? 0) : 0;
  const song: SavedSong = { id: track.id, name, opened: Date.now(), seconds: track.track.duration, isolated: audio ? !!audio.full : !!was?.isolated, bytes: sound + trackBytes(track.track), trackBytes: trackBytes(track.track) };
  const old = all.filter((s) => s.id !== track.id).slice(MAX_SONGS - 1);
  await tx("readwrite", (s) => {
    for (const o of old) for (const name of STORES) s[name].delete(o.id);
    s.songs.put(song);
    s.tracks.put(track);
    if (audio) s.audio.put(audio);
  });
  // ask the browser not to clear this under storage pressure; it may say no, and that is fine
  void navigator.storage?.persist?.().catch(() => false);
}

/** A song was reopened as it was kept: it moves to the top of the list. */
export async function touchSong(song: SavedSong): Promise<void> {
  await tx("readwrite", (s) => void s.songs.put({ ...song, opened: Date.now() }));
}

export async function forgetSong(id: string): Promise<void> {
  await tx("readwrite", (s) => {
    for (const name of STORES) s[name].delete(id);
  });
}

import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  type CollectionReference,
  type DocumentReference,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import {
  setDoc,
  setDocQuietly,
  updateDoc,
  updateDocQuietly,
  writeBatchQuietly,
} from '@/lib/saveStatus';

// Keep every single Firestore document well under the 1 MB entity limit
// (leaving room for protobuf wire overhead and array/map metadata).
export const FIRESTORE_NOTE_LIMIT = 180_000;

export const byteSize = (s: string): number => new TextEncoder().encode(s).length;

/** Convert a note key (e.g. "pt:123", "__overall__") into a safe Firestore doc ID. */
export function noteKeyToDocId(key: string): string {
  if (key === '__overall__') return 'overall_note';
  return encodeURIComponent(key);
}

/** Delete obsolete chunk documents from a subcollection. */
export async function clearChunks(colRef: CollectionReference, keepGeneration?: string): Promise<void> {
  const snap = await getDocs(colRef);
  if (snap.empty) return;
  const obsolete = snap.docs.filter(d => !keepGeneration || d.data().generation !== keepGeneration);
  for (let start = 0; start < obsolete.length; start += 200) {
    const batch = writeBatchQuietly(db);
    obsolete.slice(start, start + 200).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
}

/** Split a string value that alone exceeds `limit` bytes into ordered parts. */
export function splitLargeValue(key: string, value: string, limit: number): Array<[string, string]> {
  if (byteSize(value) <= limit) return [[key, value]];
  const parts: string[] = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(value.length, start + limit);
    while (end > start && byteSize(value.slice(start, end)) > limit) {
      end = start + Math.max(1, Math.floor((end - start) / 2));
    }
    parts.push(value.slice(start, end));
    start = end;
  }
  return parts.map((p, i) => [`${key}\u0001${i}\u0001${parts.length}`, p]);
}

/** Greedily bin-pack [key, value] string entries into chunk objects under `limit` bytes. */
export function packEntries(entries: Array<[string, string]>, limit: number): Array<Record<string, string>> {
  const chunks: Array<Record<string, string>> = [];
  let current: Record<string, string> = {};
  let currentSize = 2; // "{}"
  for (const [k, v] of entries) {
    const entrySize = byteSize(JSON.stringify(k)) + byteSize(JSON.stringify(v)) + 1;
    if (Object.keys(current).length > 0 && currentSize + entrySize > limit) {
      chunks.push(current);
      current = {};
      currentSize = 2;
    }
    current[k] = v;
    currentSize += entrySize;
  }
  if (Object.keys(current).length > 0) chunks.push(current);
  return chunks;
}

/** Reverse of splitLargeValue + packEntries: merges all chunk entries back into a flat map. */
export function reassembleEntries(entries: Array<[string, string]>): Record<string, string> {
  const groups = new Map<string, Array<{ index: number; value: string }>>();
  const direct: Record<string, string> = {};
  for (const [k, v] of entries) {
    const parts = k.split('\u0001');
    if (parts.length === 3) {
      const base = parts[0];
      if (!groups.has(base)) groups.set(base, []);
      groups.get(base)!.push({ index: Number(parts[1]), value: v });
    } else {
      direct[k] = v;
    }
  }
  groups.forEach((parts, base) => {
    parts.sort((a, b) => a.index - b.index);
    direct[base] = parts.map(p => p.value).join('');
  });
  return direct;
}

/** Write pre-packed chunk objects individually (never batched together) so each
 *  Firestore request stays under FIRESTORE_NOTE_LIMIT. */
export async function writeChunks(
  colRef: CollectionReference,
  chunks: Array<Record<string, string>>,
  options?: { quiet?: boolean; docIdPrefix?: string },
): Promise<string> {
  const generation = doc(colRef).id;
  const writer = options?.quiet ? setDocQuietly : setDoc;
  const prefix = options?.docIdPrefix ?? '';
  for (let start = 0; start < chunks.length; start += 6) {
    await Promise.all(
      chunks.slice(start, start + 6).map((data, offset) => {
        const index = start + offset;
        const pairs = Object.entries(data).map(([k, v]) => ({ k, v }));
        return writer(doc(colRef, `${prefix}${generation}_${index}`), { generation, data: pairs });
      }),
    );
  }
  return generation;
}

/** Read a selected generation, or legacy numeric chunk docs, and flatten entries. */
export async function readChunkEntries(
  colRef: CollectionReference,
  generation?: string,
  chunkCount?: number,
): Promise<Array<[string, string]>> {
  const snap = generation
    ? await getDocs(query(colRef, where('generation', '==', generation)))
    : await getDocs(colRef);
  const sorted = snap.docs.slice().sort((a, b) => {
    const index = (id: string) => Number(id.slice(id.lastIndexOf('_') + 1));
    return generation ? index(a.id) - index(b.id) : Number(a.id) - Number(b.id);
  });
  const entries: Array<[string, string]> = [];
  for (const d of sorted) {
    const raw = d.data().data;
    if (Array.isArray(raw)) {
      for (const pair of raw as Array<{ k: string; v: string }>) entries.push([pair.k, pair.v]);
    } else if (raw && typeof raw === 'object') {
      entries.push(...Object.entries(raw as Record<string, string>));
    }
  }
  if (generation && chunkCount && sorted.length !== chunkCount) {
    throw new Error(`Incomplete note backup: expected ${chunkCount} chunks, received ${sorted.length}`);
  }
  return entries;
}

export interface ReadCourseNotesResult {
  exists: boolean;
  overallNote: string;
  notes: Record<string, string>;
  chunked?: boolean;
  savedAt?: number;
}

/** Read a courseNotes document from an already-fetched DocumentSnapshot.
 *  Reads the base snapshot (inline or chunked) and then overlays any
 *  incremental per-note entries from the `items` subcollection. */
export async function readCourseNotesFromSnap(
  notesDocRef: DocumentReference,
  snap: Awaited<ReturnType<typeof getDoc>>,
): Promise<ReadCourseNotesResult> {
  if (!snap.exists()) {
    return { exists: false, overallNote: '', notes: {}, chunked: false };
  }
  const data = snap.data() as {
    overallNote?: string;
    notes?: Record<string, string>;
    chunked?: boolean;
    chunkGeneration?: string;
    chunkCount?: number;
    hasItems?: boolean;
    storageMode?: string;
    savedAt?: number;
  };

  let overallNote = '';
  let notes: Record<string, string> = {};

  if (data.chunked) {
    const entries = await readChunkEntries(collection(notesDocRef, 'chunks'), data.chunkGeneration, data.chunkCount);
    const merged = reassembleEntries(entries);
    overallNote = merged['__overall__'] || '';
    delete merged['__overall__'];
    notes = merged;
  } else {
    overallNote = data.overallNote || '';
    notes = { ...(data.notes || {}) };
  }

  if (data.hasItems || data.storageMode === 'items') {
    const itemsSnap = await getDocs(collection(notesDocRef, 'items'));
    const chunkedItems: Array<{ ref: DocumentReference; key: string; chunkGeneration?: string; chunkCount?: number }> = [];

    for (const itemDoc of itemsSnap.docs) {
      const itemData = itemDoc.data() as {
        key?: string;
        value?: string;
        deleted?: boolean;
        chunked?: boolean;
        chunkGeneration?: string;
        chunkCount?: number;
      };
      const key = itemData.key;
      if (!key) continue;
      if (itemData.deleted) {
        if (key === '__overall__') overallNote = '';
        else delete notes[key];
      } else if (!itemData.chunked) {
        if (key === '__overall__') overallNote = itemData.value || '';
        else if (itemData.value) notes[key] = itemData.value;
        else delete notes[key];
      } else {
        chunkedItems.push({
          ref: itemDoc.ref,
          key,
          chunkGeneration: itemData.chunkGeneration,
          chunkCount: itemData.chunkCount,
        });
      }
    }

    if (chunkedItems.length > 0) {
      await Promise.all(
        chunkedItems.map(async item => {
          const entries = await readChunkEntries(
            collection(item.ref, 'chunks'),
            item.chunkGeneration,
            item.chunkCount,
          );
          const merged = reassembleEntries(entries);
          const val = merged[item.key] || '';
          if (item.key === '__overall__') overallNote = val;
          else if (val) notes[item.key] = val;
          else delete notes[item.key];
        }),
      );
    }
  }

  return {
    exists: true,
    overallNote,
    notes,
    chunked: !!data.chunked,
    savedAt: data.savedAt,
  };
}

/** Read the complete companion note document, including base chunks and `items` overlay. */
export async function readCourseNotes(
  notesDocRef: DocumentReference,
): Promise<ReadCourseNotesResult> {
  const snap = await getDoc(notesDocRef);
  return readCourseNotesFromSnap(notesDocRef, snap);
}

/** Write or update a single note item under `courseNotes/{courseId}/items/{docId}`.
 *  Only chunks if this individual note exceeds FIRESTORE_NOTE_LIMIT. */
async function writeSingleNoteItem(
  itemsRef: CollectionReference,
  key: string,
  value: string,
  updatedAt: number,
  quiet = false,
): Promise<void> {
  const itemRef = doc(itemsRef, noteKeyToDocId(key));
  const writer = quiet ? setDocQuietly : setDoc;
  const serializedSize = byteSize(JSON.stringify({ key, value }));
  if (serializedSize <= FIRESTORE_NOTE_LIMIT) {
    await writer(itemRef, { key, value, deleted: false, chunked: false, updatedAt }, { merge: false });
    return;
  }
  const parts = splitLargeValue(key, value, FIRESTORE_NOTE_LIMIT);
  const chunks = packEntries(parts, FIRESTORE_NOTE_LIMIT);
  const itemChunksRef = collection(itemRef, 'chunks');
  const chunkGeneration = await writeChunks(itemChunksRef, chunks, { quiet });
  await writer(
    itemRef,
    { key, value: '', deleted: false, chunked: true, chunkCount: chunks.length, chunkGeneration, updatedAt },
    { merge: false },
  );
  clearChunks(itemChunksRef, chunkGeneration).catch(() => {});
}

/** Mark a single note item as deleted in `courseNotes/{courseId}/items/{docId}`. */
async function markNoteItemDeleted(
  itemsRef: CollectionReference,
  key: string,
  updatedAt: number,
  quiet = false,
): Promise<void> {
  const itemRef = doc(itemsRef, noteKeyToDocId(key));
  const writer = quiet ? setDocQuietly : setDoc;
  await writer(itemRef, { key, value: '', deleted: true, chunked: false, updatedAt }, { merge: false });
  clearChunks(collection(itemRef, 'chunks')).catch(() => {});
}

/** Incrementally write ONLY changed/deleted notes into `courseNotes/{courseId}/items`
 *  without touching or re-uploading the existing base snapshot. */
export async function writeCourseNotesOverlay(
  notesDocRef: DocumentReference,
  params: {
    upserts: Array<[string, string]>;
    deletes: string[];
    savedAt: number;
    docExists: boolean;
    quiet?: boolean;
  },
): Promise<void> {
  const { upserts, deletes, savedAt, docExists, quiet = false } = params;
  const itemsRef = collection(notesDocRef, 'items');

  for (let start = 0; start < upserts.length; start += 8) {
    await Promise.all(
      upserts.slice(start, start + 8).map(([key, value]) =>
        writeSingleNoteItem(itemsRef, key, value, savedAt, quiet),
      ),
    );
  }

  for (let start = 0; start < deletes.length; start += 8) {
    await Promise.all(
      deletes.slice(start, start + 8).map(key =>
        markNoteItemDeleted(itemsRef, key, savedAt, quiet),
      ),
    );
  }

  if (docExists) {
    const updater = quiet ? updateDocQuietly : updateDoc;
    await updater(notesDocRef, { savedAt, hasItems: true });
  } else {
    const writer = quiet ? setDocQuietly : setDoc;
    await writer(
      notesDocRef,
      { savedAt, overallNote: '', notes: {}, chunked: false, hasItems: true },
      { merge: false },
    );
  }
}

/** Pack note map + overallNote into <= FIRESTORE_NOTE_LIMIT chunks. */
export function buildNoteChunks(notesData: { overallNote: string; notes: Record<string, string> }): Array<Record<string, string>> {
  const entries: Array<[string, string]> = [];
  if (notesData.overallNote) entries.push(['__overall__', notesData.overallNote]);
  for (const [key, value] of Object.entries(notesData.notes)) {
    if (value) entries.push([key, value]);
  }
  const split = entries.flatMap(([key, value]) => splitLargeValue(key, value, FIRESTORE_NOTE_LIMIT));
  return packEntries(split, FIRESTORE_NOTE_LIMIT);
}

/** Publish a complete courseNotes snapshot (chunked when > FIRESTORE_NOTE_LIMIT). */
export async function writeCourseNotesSnapshot(
  notesDocRef: DocumentReference,
  notesData: { overallNote: string; notes: Record<string, string> },
  savedAt: number,
  wasChunked = false,
  quiet = false,
): Promise<void> {
  const chunksRef = collection(notesDocRef, 'chunks');
  const dataSize = byteSize(JSON.stringify(notesData));
  const writer = quiet ? setDocQuietly : setDoc;
  let payload: Record<string, unknown>;
  if (dataSize > FIRESTORE_NOTE_LIMIT) {
    const chunks = buildNoteChunks(notesData);
    const chunkGeneration = await writeChunks(chunksRef, chunks, { quiet });
    payload = { savedAt, overallNote: '', notes: {}, chunked: true, chunkCount: chunks.length, chunkGeneration, hasItems: false };
  } else {
    payload = JSON.parse(JSON.stringify({ savedAt, ...notesData, chunked: false, hasItems: false }));
  }

  await writer(notesDocRef, payload, { merge: false });
  if (wasChunked || payload.chunked) {
    clearChunks(chunksRef, typeof payload.chunkGeneration === 'string' ? payload.chunkGeneration : undefined).catch(err =>
      console.warn('[StudyContext] clearChunks background cleanup error:', err),
    );
  }
}

/** Write LiveSync notes payload to shareRequests/{shareId}/syncPayloads,
 *  automatically chunking when the JSON exceeds FIRESTORE_NOTE_LIMIT. */
export async function writeSyncPayloadNotes(
  syncPayloadsCol: CollectionReference,
  notesData: { overallNote: string; notes: Record<string, string> },
  syncedAt: number,
): Promise<void> {
  const notesJson = JSON.stringify(notesData);
  const notesDocRef = doc(syncPayloadsCol, 'notes');
  if (byteSize(notesJson) <= FIRESTORE_NOTE_LIMIT) {
    await setDocQuietly(notesDocRef, { notesJson, chunked: false, syncedAt });
    return;
  }
  const chunks = buildNoteChunks(notesData);
  const chunkGeneration = await writeChunks(syncPayloadsCol, chunks, {
    quiet: true,
    docIdPrefix: 'notes_chunk_',
  });
  await setDocQuietly(notesDocRef, {
    notesJson: '',
    chunked: true,
    chunkCount: chunks.length,
    chunkGeneration,
    syncedAt,
  });
  // Clean up older notes_chunk_* docs in the background
  void (async () => {
    try {
      const snap = await getDocs(syncPayloadsCol);
      const obsolete = snap.docs.filter(
        d => d.id.startsWith('notes_chunk_') && d.data().generation !== chunkGeneration,
      );
      for (let start = 0; start < obsolete.length; start += 200) {
        const batch = writeBatchQuietly(db);
        obsolete.slice(start, start + 200).forEach(d => batch.delete(d.ref));
        await batch.commit();
      }
    } catch { /* best-effort cleanup */ }
  })();
}

/** Read LiveSync notes payload from shareRequests/{shareId}/syncPayloads/notes,
 *  supporting both inline notesJson and chunked notes_chunk_* documents. */
export async function readSyncPayloadNotes(
  syncPayloadsCol: CollectionReference,
  notesSnap: Awaited<ReturnType<typeof getDoc>>,
): Promise<string | undefined> {
  if (!notesSnap.exists()) return undefined;
  const data = notesSnap.data() as {
    notesJson?: string;
    chunked?: boolean;
    chunkGeneration?: string;
    chunkCount?: number;
  };
  if (!data.chunked) {
    return data.notesJson || undefined;
  }
  const entries = await readChunkEntries(syncPayloadsCol, data.chunkGeneration, data.chunkCount);
  const merged = reassembleEntries(entries);
  const overallNote = merged['__overall__'] || '';
  delete merged['__overall__'];
  return JSON.stringify({ overallNote, notes: merged });
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Layout } from '@/components/Layout';
import { ScrollReveal } from '@/components/ScrollReveal';
import { ConfirmModal } from '@/components/ui';
import { useStudy } from '@/context/StudyContext';
import { useAuth } from '@/context/AuthContext';
import { useCourse } from '@/context/CourseContext';
import { useAdmin } from '@/context/AdminContext';
import { useLang } from '@/context/LangContext';
import { db } from '@/lib/firebase';
import { setDoc, setDocQuietly, updateDocQuietly } from '@/lib/saveStatus';
import { exportHtmlToPdf } from '@/lib/pdfExport';
import { useBackHandler } from '@/lib/backHandler';
import { cn, CARD_ACCENTS } from '@/lib/utils';
import { collection, doc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CalendarClock,
  Plus,
  Eye,
  BookOpen,
  Search,
  FileDown,
  Copy,
  ClipboardPaste,
  CheckCheck,
  Pencil,
  Trash2,
  X,
  Check,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Lock,
  User as UserIcon,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';

export interface EventoItem {
  id: string;
  text: string;
  createdAt: number;
}

// subjectId -> yearStr -> EventoItem[]
export type EventoStore = Record<string, Record<string, EventoItem[]>>;
export type ActiveEventoTab = 'course' | 'personal' | 'extra';
interface AllEventoStores {
  course: EventoStore;
  personal: EventoStore;
  extra: EventoStore;
}

const EMPTY_ALL_EVENTO: AllEventoStores = { course: {}, personal: {}, extra: {} };

function localEventoKey(email: string, courseId: string): string {
  return `@study_evento_v2_${email}_${courseId}`;
}

function loadLocalEvento(email: string, courseId: string): AllEventoStores {
  try {
    const raw = localStorage.getItem(localEventoKey(email, courseId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AllEventoStores>;
      return {
        course: parsed.course && typeof parsed.course === 'object' ? parsed.course : {},
        personal: parsed.personal && typeof parsed.personal === 'object' ? parsed.personal : {},
        extra: parsed.extra && typeof parsed.extra === 'object' ? parsed.extra : {},
      };
    }
    // Legacy v1 fallback
    const legacyRaw = localStorage.getItem(`@study_evento_v1_${email}_${courseId}`);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      if (parsed && typeof parsed === 'object') {
        return { course: parsed as EventoStore, personal: {}, extra: {} };
      }
    }
    return EMPTY_ALL_EVENTO;
  } catch {
    return EMPTY_ALL_EVENTO;
  }
}

function saveLocalEvento(email: string, courseId: string, data: AllEventoStores): void {
  try {
    localStorage.setItem(localEventoKey(email, courseId), JSON.stringify(data));
  } catch { /* ignore quota */ }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type EventEra = 'AD' | 'BC';

function parseYearKey(raw: string): { num: number; era: EventEra; signed: number } {
  const s = raw.trim().toUpperCase();
  const bcMatch = s.match(/^(\d{1,4})\s*BC$/);
  if (bcMatch) {
    const num = Number(bcMatch[1]) || 0;
    return { num, era: 'BC', signed: -num };
  }
  const adMatch = s.match(/^(\d{1,4})(?:\s*AD)?$/);
  if (adMatch) {
    const num = Number(adMatch[1]) || 0;
    return { num, era: 'AD', signed: num };
  }
  const fallback = Number(s.replace(/[^0-9]/g, '')) || 0;
  return { num: fallback, era: 'AD', signed: fallback };
}

function buildYearKey(numStr: string, era: EventEra): string {
  const clean = numStr.trim();
  return era === 'BC' ? `${clean} BC` : clean;
}

function formatYearDisplay(raw: string, _isBn?: boolean): string {
  const parsed = parseYearKey(raw);
  if (parsed.era === 'BC') {
    return `${parsed.num} খ্রিস্টপূর্ব (BC)`;
  }
  return `${parsed.num} খ্রিষ্টাব্দ (AD)`;
}

export function Evento() {
  const { subjects } = useStudy();
  const { user } = useAuth();
  const { activeCourseId, sharedCoursesMeta } = useCourse();
  const { isAdmin, appContact } = useAdmin();
  const { lang } = useLang();
  const isBn = lang === 'bn';

  const activeSharedMeta = activeCourseId ? sharedCoursesMeta[activeCourseId] : undefined;
  const isSharedCourse = !!activeSharedMeta;
  const canViewCourseEvento = isAdmin || isSharedCourse;
  const isCourseEventoReadOnly = isSharedCourse;

  const [activeTab, setActiveTab] = useState<ActiveEventoTab>('personal');
  useEffect(() => {
    if (!canViewCourseEvento && activeTab === 'course') {
      setActiveTab('personal');
    }
  }, [canViewCourseEvento, activeTab]);

  // Tab-specific permissions matching Test section rules
  const canEditCurrentTab = activeTab !== 'course' || !isCourseEventoReadOnly;
  const canDeleteCurrentTab = activeTab !== 'course' || !isCourseEventoReadOnly;
  const canDownloadCurrentTab =
    activeTab !== 'course' || !activeSharedMeta || activeSharedMeta.permissions.downloadNotes === true;
  // Only Admin can copy or paste Evento data
  const canCopyEvento = isAdmin;
  const canPasteEvento = isAdmin;

  // Separate sub-section for View Evento (landing shows the two buttons; View Evento opens subject list)
  const [inViewSection, setInViewSection] = useState(false);
  const [allEventoData, setAllEventoData] = useState<AllEventoStores>(EMPTY_ALL_EVENTO);
  const [loaded, setLoaded] = useState(false);
  const eventoData = allEventoData[activeTab];

  // Add Evento bottom sheet (~70% screen)
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [subjectDropdownOpen, setSubjectDropdownOpen] = useState(false);
  const subjectDropdownRef = useRef<HTMLDivElement>(null);
  const [yearInput, setYearInput] = useState<string>('');
  const [eraInput, setEraInput] = useState<EventEra | ''>('');
  const [eraDropdownOpen, setEraDropdownOpen] = useState(false);
  const eraDropdownRef = useRef<HTMLDivElement>(null);
  const [eventText, setEventText] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // View Evento A4 Page modal
  const [viewSubjectId, setViewSubjectId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [editingItem, setEditingItem] = useState<{ year: string; id: string; text: string } | null>(null);
  const [editingYear, setEditingYear] = useState<{ oldYear: string; newYear: string; newEra: EventEra } | null>(null);
  const [confirmDeleteEvent, setConfirmDeleteEvent] = useState<{ year: string; id: string; text: string } | null>(null);
  const [confirmDeleteYear, setConfirmDeleteYear] = useState<string | null>(null);

  useBackHandler(!!confirmDeleteEvent, () => setConfirmDeleteEvent(null));
  useBackHandler(!!confirmDeleteYear, () => setConfirmDeleteYear(null));
  useBackHandler(!!editingYear, () => setEditingYear(null));
  useBackHandler(eraDropdownOpen, () => setEraDropdownOpen(false));
  useBackHandler(subjectDropdownOpen, () => setSubjectDropdownOpen(false));
  useBackHandler(addSheetOpen && !subjectDropdownOpen && !eraDropdownOpen, () => setAddSheetOpen(false));
  useBackHandler(!!editingItem, () => setEditingItem(null));
  useBackHandler(!!viewSubjectId && !editingItem && !editingYear && !confirmDeleteEvent && !confirmDeleteYear && !addSheetOpen, () => {
    setViewSubjectId(null);
    setSearchQuery('');
  });
  useBackHandler(inViewSection && !viewSubjectId && !addSheetOpen, () => {
    setInViewSection(false);
  });

  // Close custom dropdowns on outside click
  useEffect(() => {
    if (!subjectDropdownOpen && !eraDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (subjectDropdownOpen && subjectDropdownRef.current && !subjectDropdownRef.current.contains(e.target as Node)) {
        setSubjectDropdownOpen(false);
      }
      if (eraDropdownOpen && eraDropdownRef.current && !eraDropdownRef.current.contains(e.target as Node)) {
        setEraDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [subjectDropdownOpen, eraDropdownOpen]);

  const email = user?.email ?? '';

  // Load & subscribe to Firestore users/{uid}/eventoData/{courseId}
  useEffect(() => {
    if (!user?.id || !activeCourseId) {
      setAllEventoData(EMPTY_ALL_EVENTO);
      setLoaded(false);
      return;
    }
    const localCached = loadLocalEvento(email, activeCourseId);
    setAllEventoData(localCached);

    const ref = doc(db, 'users', user.id, 'eventoData', activeCourseId);
    const unsub = onSnapshot(
      ref,
      snap => {
        if (snap.exists()) {
          const d = snap.data() as {
            courseEvents?: EventoStore;
            personalEvents?: EventoStore;
            extraEvents?: EventoStore;
            subjectEvents?: EventoStore;
          };
          const legacy = d.subjectEvents && typeof d.subjectEvents === 'object' ? d.subjectEvents : undefined;
          const nextAll: AllEventoStores = {
            course: d.courseEvents && typeof d.courseEvents === 'object'
              ? d.courseEvents
              : (isAdmin || isSharedCourse) && legacy
                ? legacy
                : {},
            personal: d.personalEvents && typeof d.personalEvents === 'object'
              ? d.personalEvents
              : !isAdmin && !isSharedCourse && legacy
                ? legacy
                : {},
            extra: d.extraEvents && typeof d.extraEvents === 'object' ? d.extraEvents : {},
          };
          setAllEventoData(nextAll);
          saveLocalEvento(email, activeCourseId, nextAll);
        }
        setLoaded(true);
      },
      () => {
        setLoaded(true);
      },
    );
    return unsub;
  }, [user?.id, activeCourseId, email, isAdmin, isSharedCourse]);

  // Listen for instant Course Evento live-sync from AdminContext
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ shareId: string; courseEvents: EventoStore }>).detail;
      if (!detail || detail.shareId !== activeCourseId) return;
      setAllEventoData(prev => {
        const next: AllEventoStores = { ...prev, course: detail.courseEvents || {} };
        saveLocalEvento(email, activeCourseId, next);
        return next;
      });
    };
    window.addEventListener('evento-livesync', handler);
    return () => window.removeEventListener('evento-livesync', handler);
  }, [activeCourseId, email]);

  const persistEvento = async (nextTabStore: EventoStore, tab: ActiveEventoTab = activeTab) => {
    const nextAll: AllEventoStores = { ...allEventoData, [tab]: nextTabStore };
    setAllEventoData(nextAll);
    if (!user?.id || !activeCourseId) return;
    saveLocalEvento(email, activeCourseId, nextAll);
    const fieldName =
      tab === 'course' ? 'courseEvents' : tab === 'personal' ? 'personalEvents' : 'extraEvents';
    const ref = doc(db, 'users', user.id, 'eventoData', activeCourseId);
    await setDoc(ref, { [fieldName]: nextTabStore, updatedAt: Date.now() }, { mergeFields: [fieldName, 'updatedAt'] });

    // If Admin edited Course Evento on their own course, live-sync to accepted recipients
    if (tab === 'course' && isAdmin && !isSharedCourse) {
      (async () => {
        try {
          const q = query(
            collection(db, 'shareRequests'),
            where('fromAdminUid', '==', user.id),
          );
          const sharesSnap = await getDocs(q);
          const syncedAt = Date.now();
          for (const shareDoc of sharesSnap.docs) {
            const shareData = shareDoc.data();
            if (shareData.courseId !== activeCourseId || shareData.status !== 'accepted') continue;
            const sharedSubjectIds = shareData.sharedSubjectIds as string[] | undefined;
            const filteredCourseEvents: EventoStore = {};
            for (const [subjId, yearMap] of Object.entries(nextTabStore)) {
              if (!sharedSubjectIds || sharedSubjectIds.includes(subjId)) {
                filteredCourseEvents[subjId] = yearMap;
              }
            }
            const syncPayloadsCol = collection(db, 'shareRequests', shareDoc.id, 'syncPayloads');
            await setDocQuietly(doc(syncPayloadsCol, 'evento'), {
              eventoJson: JSON.stringify(filteredCourseEvents),
              syncedAt,
            });
            await updateDocQuietly(doc(db, 'shareRequests', shareDoc.id), {
              'courseSnapshot.eventoJson': '',
              syncedAt,
            });
          }
        } catch { /* best-effort live-sync */ }
      })();
    }
  };

  const openAddSheet = (preselectSubjectId?: string) => {
    if (!canEditCurrentTab) {
      toast.error(
        isBn
          ? 'কোর্স ইভেন্ট শুধুমাত্র দেখা যাবে। নিজের ইভেন্ট যোগ করতে Personal বা Extra ট্যাব ব্যবহার করুন।'
          : 'Course Events is read-only. Use Personal or Extra tab to add your own events.',
      );
      return;
    }
    setSelectedSubjectId(preselectSubjectId ?? viewSubjectId ?? '');
    setSubjectDropdownOpen(false);
    setEraDropdownOpen(false);
    setYearInput('');
    setEraInput('');
    setEventText('');
    setAddSheetOpen(true);
  };

  const handleSaveNewEvent = async () => {
    if (!canEditCurrentTab) return;
    const subjId = selectedSubjectId;
    const cleanYear = yearInput.trim();
    const cleanText = eventText.trim();
    if (!subjId) {
      toast.error(isBn ? 'অনুগ্রহ করে একটি সাবজেক্ট সিলেক্ট করুন' : 'Please select a subject');
      return;
    }
    if (!/^\d{1,4}$/.test(cleanYear)) {
      toast.error(isBn ? 'সঠিক সাল লিখুন (যেমন: 1947)' : 'Enter a valid year (e.g. 1947)');
      return;
    }
    if (!eraInput) {
      toast.error(isBn ? 'অনুগ্রহ করে খ্রিষ্টাব্দ / খ্রিস্টপূর্ব সিলেক্ট করুন' : 'Please select AD or BC');
      return;
    }
    if (!cleanText) {
      toast.error(isBn ? 'অনুগ্রহ করে ঘটনাটি লিখুন' : 'Please enter the event description');
      return;
    }

    const yearKey = buildYearKey(cleanYear, eraInput);

    setSaving(true);
    try {
      const existingSubject = eventoData[subjId] ?? {};
      const existingYearEvents = existingSubject[yearKey] ?? [];
      const newItem: EventoItem = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        text: cleanText,
        createdAt: Date.now(),
      };
      const next: EventoStore = {
        ...eventoData,
        [subjId]: {
          ...existingSubject,
          [yearKey]: [...existingYearEvents, newItem],
        },
      };
      await persistEvento(next);
      setAddSheetOpen(false);
      setEventText('');
      setYearInput('');
      setEraInput('');
      toast.success(isBn ? 'ইভেন্ট সফলভাবে সেভ হয়েছে' : 'Event saved successfully');
    } catch {
      toast.error(isBn ? 'ইভেন্ট সেভ করতে সমস্যা হয়েছে' : 'Failed to save event');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditedEvent = async () => {
    if (!viewSubjectId || !editingItem || !canEditCurrentTab) return;
    const cleanText = editingItem.text.trim();
    if (!cleanText) {
      toast.error(isBn ? 'ঘটনার লেখা খালি রাখা যাবে না' : 'Event text cannot be empty');
      return;
    }
    const subjMap = eventoData[viewSubjectId] ?? {};
    const yearList = subjMap[editingItem.year] ?? [];
    const updatedList = yearList.map(item =>
      item.id === editingItem.id ? { ...item, text: cleanText } : item,
    );
    const next: EventoStore = {
      ...eventoData,
      [viewSubjectId]: {
        ...subjMap,
        [editingItem.year]: updatedList,
      },
    };
    await persistEvento(next);
    setEditingItem(null);
    toast.success(isBn ? 'ইভেন্ট আপডেট হয়েছে' : 'Event updated');
  };

  const handleDeleteEvent = async (year: string, id: string) => {
    if (!viewSubjectId || !canDeleteCurrentTab) return;
    const subjMap = { ...(eventoData[viewSubjectId] ?? {}) };
    const remaining = (subjMap[year] ?? []).filter(item => item.id !== id);
    if (remaining.length === 0) {
      delete subjMap[year];
    } else {
      subjMap[year] = remaining;
    }
    const next: EventoStore = {
      ...eventoData,
      [viewSubjectId]: subjMap,
    };
    await persistEvento(next);
    toast.success(isBn ? 'ইভেন্ট মুছে ফেলা হয়েছে' : 'Event deleted');
  };

  const handleSaveEditedYear = async () => {
    if (!viewSubjectId || !editingYear || !canEditCurrentTab) return;
    const oldYear = editingYear.oldYear;
    const cleanNum = editingYear.newYear.trim();
    if (!/^\d{1,4}$/.test(cleanNum)) {
      toast.error(isBn ? 'সঠিক সাল লিখুন (যেমন: 1947)' : 'Enter a valid year (e.g. 1947)');
      return;
    }
    const newYearKey = buildYearKey(cleanNum, editingYear.newEra);
    if (newYearKey === oldYear) {
      setEditingYear(null);
      return;
    }
    const subjMap = { ...(eventoData[viewSubjectId] ?? {}) };
    const movingEvents = subjMap[oldYear] ?? [];
    const targetEvents = subjMap[newYearKey] ?? [];
    delete subjMap[oldYear];
    subjMap[newYearKey] = [...targetEvents, ...movingEvents];
    await persistEvento({
      ...eventoData,
      [viewSubjectId]: subjMap,
    });
    setEditingYear(null);
    toast.success(isBn ? 'সাল আপডেট হয়েছে' : 'Year updated');
  };

  const handleDeleteYear = async (year: string) => {
    if (!viewSubjectId || !canDeleteCurrentTab) return;
    const subjMap = { ...(eventoData[viewSubjectId] ?? {}) };
    delete subjMap[year];
    await persistEvento({
      ...eventoData,
      [viewSubjectId]: subjMap,
    });
    toast.success(isBn ? `${year} সাল ও এর সব ইভেন্ট মুছে ফেলা হয়েছে` : `Deleted year ${year} and its events`);
  };

  const viewedSubject = useMemo(
    () => subjects.find(s => s.id === viewSubjectId) ?? null,
    [subjects, viewSubjectId],
  );

  const selectedSubjectObj = useMemo(
    () => subjects.find(s => s.id === selectedSubjectId) ?? null,
    [subjects, selectedSubjectId],
  );

  // Sorted ascending by chronological signed year (earliest at top, latest at bottom):
  // e.g. 650 BC (-650) -> 300 BC (-300) -> 2001 AD -> 2026 AD
  const sortedYearGroups = useMemo(() => {
    if (!viewSubjectId) return [];
    const subjMap = eventoData[viewSubjectId] ?? {};
    const q = searchQuery.trim().toLowerCase();
    return Object.entries(subjMap)
      .map(([year, events]) => {
        const parsed = parseYearKey(year);
        const displayLabel = formatYearDisplay(year, isBn);
        return {
          year,
          signedYear: parsed.signed,
          era: parsed.era,
          displayLabel,
          events: q
            ? events.filter(
                ev =>
                  ev.text.toLowerCase().includes(q) ||
                  year.toLowerCase().includes(q) ||
                  displayLabel.toLowerCase().includes(q),
              )
            : events,
        };
      })
      .filter(group => group.events.length > 0)
      .sort((a, b) => a.signedYear - b.signedYear);
  }, [viewSubjectId, eventoData, searchQuery, isBn]);

  const EVENTO_CLIPBOARD_KEY = '@study_evento_clipboard_v1';

  const handleCopyAll = async () => {
    if (!canCopyEvento || !viewedSubject) return;
    const lines: string[] = [`${viewedSubject.title} — Events`, ''];
    for (const group of sortedYearGroups) {
      lines.push(`[${group.year}]`);
      group.events.forEach((ev, idx) => {
        lines.push(`${idx + 1}. ${ev.text}`);
      });
      lines.push('');
    }
    const payload = {
      sourceTitle: viewedSubject.title,
      copiedAt: Date.now(),
      groups: sortedYearGroups.map(g => ({
        year: g.year,
        events: g.events.map(ev => ev.text),
      })),
    };
    try {
      localStorage.setItem(EVENTO_CLIPBOARD_KEY, JSON.stringify(payload));
    } catch { /* ignore storage quota */ }
    try {
      await navigator.clipboard.writeText(lines.join('\n').trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast.success(isBn ? 'কপি করা হয়েছে' : 'Copied to clipboard');
    } catch {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast.success(isBn ? 'কপি করা হয়েছে' : 'Copied');
    }
  };

  const parseEventoTextGroups = (raw: string): Array<{ year: string; events: string[] }> | null => {
    const lines = raw.split(/\r?\n/);
    const groups: Array<{ year: string; events: string[] }> = [];
    let currentYear: string | null = null;
    let currentEvents: string[] = [];

    for (const line of lines) {
      const yearMatch = line.trim().match(/^\[(\d{1,4}(?:\s+(?:BC|AD))?)\]$/i);
      if (yearMatch) {
        if (currentYear && currentEvents.length > 0) {
          groups.push({ year: currentYear, events: currentEvents });
        }
        const parsed = parseYearKey(yearMatch[1]);
        currentYear = buildYearKey(String(parsed.num), parsed.era);
        currentEvents = [];
        continue;
      }
      if (currentYear) {
        const itemMatch = line.match(/^\d+\.\s+(.*)$/);
        if (itemMatch) {
          currentEvents.push(itemMatch[1]);
        } else if (line.trim() && currentEvents.length > 0) {
          currentEvents[currentEvents.length - 1] += '\n' + line;
        }
      }
    }
    if (currentYear && currentEvents.length > 0) {
      groups.push({ year: currentYear, events: currentEvents });
    }
    return groups.length > 0 ? groups : null;
  };

  const handlePasteEvento = async () => {
    if (!canPasteEvento) return;

    let clipText = '';
    try {
      if (navigator.clipboard?.readText) {
        clipText = (await navigator.clipboard.readText()).trim();
      }
    } catch { /* clipboard read may be blocked in WebView; fallback to localStorage */ }

    let structuredGroups = clipText ? parseEventoTextGroups(clipText) : null;

    if (!structuredGroups && !clipText) {
      try {
        const rawLocal = localStorage.getItem(EVENTO_CLIPBOARD_KEY);
        if (rawLocal) {
          const parsed = JSON.parse(rawLocal) as { groups?: Array<{ year: string; events: string[] }> };
          if (Array.isArray(parsed.groups) && parsed.groups.length > 0) {
            structuredGroups = parsed.groups;
          }
        }
      } catch { /* ignore */ }
    }

    if (structuredGroups && structuredGroups.length > 0) {
      const totalItems = structuredGroups.reduce((s, g) => s + g.events.length, 0);
      if (totalItems === 1) {
        const parsed = parseYearKey(structuredGroups[0].year);
        setYearInput(String(parsed.num));
        setEraInput(parsed.era);
        setEventText(structuredGroups[0].events[0]);
        toast.success(isBn ? 'ইভেন্ট পেস্ট করা হয়েছে' : 'Event pasted');
        return;
      }

      if (!selectedSubjectId) {
        toast.error(isBn ? 'পেস্ট করার আগে একটি সাবজেক্ট সিলেক্ট করুন' : 'Please select a subject before pasting');
        return;
      }

      setSaving(true);
      try {
        const existingSubject = { ...(eventoData[selectedSubjectId] ?? {}) };
        let addedCount = 0;
        for (const g of structuredGroups) {
          const prevList = existingSubject[g.year] ?? [];
          const existingTexts = new Set(prevList.map(i => i.text.trim()));
          const newItems: EventoItem[] = [];
          for (const txt of g.events) {
            const clean = txt.trim();
            if (!clean || existingTexts.has(clean)) continue;
            existingTexts.add(clean);
            newItems.push({
              id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${addedCount}`,
              text: clean,
              createdAt: Date.now() + addedCount,
            });
            addedCount++;
          }
          if (newItems.length > 0) {
            existingSubject[g.year] = [...prevList, ...newItems];
          }
        }
        if (addedCount === 0) {
          toast.info(isBn ? 'এই ইভেন্টগুলো আগে থেকেই আছে' : 'All copied events already exist in this subject');
          return;
        }
        await persistEvento({
          ...eventoData,
          [selectedSubjectId]: existingSubject,
        });
        setAddSheetOpen(false);
        setYearInput('');
        setEventText('');
        toast.success(
          isBn ? `${addedCount}টি ইভেন্ট পেস্ট ও সেভ হয়েছে` : `Pasted & saved ${addedCount} events`,
        );
      } catch {
        toast.error(isBn ? 'পেস্ট করতে সমস্যা হয়েছে' : 'Failed to paste events');
      } finally {
        setSaving(false);
      }
      return;
    }

    if (clipText) {
      setEventText(prev => (prev.trim() ? `${prev}\n${clipText}` : clipText));
      toast.success(isBn ? 'টেক্সট পেস্ট করা হয়েছে' : 'Text pasted');
      return;
    }

    toast.error(isBn ? 'পেস্ট করার মতো কিছু কপি করা নেই' : 'Nothing copied to paste');
  };

  const handleDownloadPdf = () => {
    if (!canDownloadCurrentTab || !viewedSubject) return;
    const safeTitle = escapeHtml(`${viewedSubject.title} — Events`);
    const now = new Date();
    const safeDate =
      now.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
      ', ' +
      now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

    const safeWebsite = escapeHtml(appContact.website || '');
    const websiteSpan = safeWebsite ? `<span>🌐 Website : <a href="${safeWebsite}">${safeWebsite}</a></span>` : '';
    const isOfficial = isAdmin || !!activeSharedMeta;
    const createdBySpan = isOfficial
      ? `<span>📝 Created by : Learning Sathi team</span>`
      : `<span>📝 Created by : ${escapeHtml(email || 'Learning Sathi team')}</span>`;
    const printedBySpan = isOfficial && email ? `<span>🖨️ Printed by : ${escapeHtml(email)}</span>` : '';
    const whatsAppSpan = isOfficial && appContact.whatsapp ? `<span>💬 WhatsApp : ${escapeHtml(appContact.whatsapp)}</span>` : '';
    const footerInner = `${createdBySpan}${whatsAppSpan}${websiteSpan}${printedBySpan}`;

    const rowsHtml = sortedYearGroups
      .map(group =>
        group.events
          .map((ev, idx) => {
            const yearCell =
              idx === 0
                ? `<td class="year-cell" rowspan="${group.events.length}">${escapeHtml(group.displayLabel)}</td>`
                : '';
            return `<tr>${yearCell}<td class="events-cell"><div class="ev-item"><span class="ev-num">${idx + 1}.</span><span class="ev-text">${escapeHtml(ev.text).replace(/\n/g, '<br/>')}</span></div></td></tr>`;
          })
          .join(''),
      )
      .join('');

    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>${safeTitle}</title>
<style>
  @page { size: A4; margin: 0 0 26px 0; }
  * { box-sizing:border-box; margin:0; padding:0; -webkit-print-color-adjust:exact !important; print-color-adjust:exact !important; }
  body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,Helvetica,sans-serif; color:#111; }
  table.pdf-layout { width:100%; border-collapse:collapse; }
  thead { display:table-header-group; } tfoot { display:table-footer-group; }
  .pdf-header-cell { height:44px; font-size:12px; background:#f9fafb; border-bottom:1px solid #e5e7eb; padding:0 40px; }
  .pdf-header-inner { display:flex; align-items:center; justify-content:space-between; height:100%; }
  .pdf-footer-cell { height:40px; font-size:10px; color:#6b7280; background:#f9fafb; border-top:1px solid #e5e7eb; text-align:center; padding:0 16px; }
  .pdf-footer-inner { display:flex; align-items:center; justify-content:center; gap:14px; flex-wrap:wrap; }
  .pdf-content-cell { padding:28px 40px; }
  h1 { font-size:20px; font-weight:700; margin-bottom:18px; padding-bottom:10px; border-bottom:2px solid #e5e7eb; }
  table.evento-table { width:100%; border-collapse:collapse; border:1.5px solid #cbd5e1; }
  table.evento-table th { background:#eef2ff; color:#1e1b4b; font-size:13px; font-weight:700; text-align:left; padding:10px 14px; border:1px solid #cbd5e1; }
  table.evento-table td { vertical-align:top; padding:10px 14px; border:1px solid #cbd5e1; font-size:13px; line-height:1.55; }
  td.year-cell { width:175px; font-weight:700; color:#312e81; background:#f8fafc; white-space:nowrap; }
  .ev-item { display:flex; gap:6px; margin-bottom:6px; }
  .ev-item:last-child { margin-bottom:0; }
  .ev-num { font-weight:700; color:#4f46e5; flex-shrink:0; }
  .ev-text { word-break:break-word; }
</style></head>
<body>
<table class="pdf-layout">
  <thead><tr><td class="pdf-header-cell"><div class="pdf-header-inner"><span>${safeDate}</span><strong>${safeTitle}</strong></div></td></tr></thead>
  <tfoot><tr><td class="pdf-footer-cell"><div class="pdf-footer-inner">${footerInner}</div></td></tr></tfoot>
  <tbody><tr><td class="pdf-content-cell">
    <h1>${safeTitle}</h1>
    ${
      rowsHtml
        ? `<table class="evento-table"><thead><tr><th>Year</th><th>Events</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        : '<p style="color:#6b7280">No events recorded yet.</p>'
    }
  </td></tr></tbody>
</table>
</body></html>`;

    exportHtmlToPdf(html, `${viewedSubject.title} Events`);
  };

  const totalEventsCount = useMemo(
    () =>
      Object.values(eventoData).reduce(
        (acc, subjMap) =>
          acc + Object.values(subjMap).reduce((s, list) => s + list.length, 0),
        0,
      ),
    [eventoData],
  );

  return (
    <Layout>
      <div className="pb-6">
        {/* Opaque Gradient Header + Tabs matching Test section style */}
        <div
          className="sticky top-0 z-20 relative overflow-hidden rounded-b-2xl shadow-lg"
          style={{ background: 'linear-gradient(135deg, hsl(243 88% 52%) 0%, hsl(283 80% 52%) 50%, hsl(313 80% 52%) 100%)' }}
        >
          <div className="absolute top-[-20px] right-[-20px] w-36 h-36 rounded-full bg-white/10 blur-2xl pointer-events-none" />
          <div className="relative px-3 sm:px-5 pt-5 pb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              {inViewSection ? (
                <button
                  type="button"
                  onClick={() => setInViewSection(false)}
                  aria-label={isBn ? 'পেছনে যান' : 'Back'}
                  className="w-11 h-11 rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center border border-white/30 shadow-lg shrink-0 hover:bg-white/30 transition-colors active:scale-95 text-white"
                >
                  <ChevronLeft size={22} />
                </button>
              ) : (
                <div className="w-11 h-11 rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center border border-white/30 shadow-lg shrink-0">
                  <CalendarClock size={22} className="text-white" strokeWidth={2.2} />
                </div>
              )}
              <div className="min-w-0">
                <h1 className="text-2xl font-bold text-white leading-tight truncate" style={{ textShadow: '0 1px 8px rgba(0,0,0,0.25)' }}>
                  {inViewSection ? 'View Events' : 'Events'}
                </h1>
                <p className="text-xs text-white/85 truncate">
                  {inViewSection
                    ? isBn
                      ? 'যেকোনো সাবজেক্টে ক্লিক করে ইভেন্ট দেখুন'
                      : 'Select a subject to open its A4 event sheet'
                    : isBn
                      ? 'সাল ভিত্তিক গুরুত্বপূর্ণ ঘটনাবলি'
                      : 'Subject-wise timeline of key events'}
                </p>
              </div>
            </div>
            {!canEditCurrentTab && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/20 text-white text-[11px] font-semibold shrink-0">
                <Lock size={11} />
                {isBn ? 'শুধু দেখা' : 'Read only'}
              </span>
            )}
          </div>

          {/* Section Tabs inside gradient header: Personal Evento, Course Evento, Extra Evento */}
          <div className="relative px-2.5 sm:px-3 pb-3 flex gap-1">
            <button
              type="button"
              onClick={() => {
                setActiveTab('personal');
                setEditingItem(null);
              }}
              className={cn(
                'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                activeTab === 'personal'
                  ? 'bg-white text-purple-700 shadow-md'
                  : 'bg-white/15 text-white/85 hover:bg-white/25',
              )}
            >
              <UserIcon size={10} className="shrink-0" />
              <span className="whitespace-nowrap">Personal Events</span>
            </button>
            {canViewCourseEvento && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('course');
                  setEditingItem(null);
                }}
                className={cn(
                  'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                  activeTab === 'course'
                    ? 'bg-white text-purple-700 shadow-md'
                    : 'bg-white/15 text-white/85 hover:bg-white/25',
                )}
              >
                <BookOpen size={10} className="shrink-0" />
                <span className="whitespace-nowrap">Course Events</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveTab('extra');
                setEditingItem(null);
              }}
              className={cn(
                'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                activeTab === 'extra'
                  ? 'bg-white text-purple-700 shadow-md'
                  : 'bg-white/15 text-white/85 hover:bg-white/25',
              )}
            >
              <Sparkles size={10} className="shrink-0" />
              <span className="whitespace-nowrap">Extra Events</span>
            </button>
          </div>
        </div>

        {/* Main View: either Landing (2 options) OR View Evento (Subject cards) */}
        <AnimatePresence mode="wait">
          <motion.div
            key={`${activeTab}-${inViewSection ? 'view' : 'landing'}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
          >
        {!inViewSection ? (
          <div key={`landing-${activeTab}`} className="px-4 pt-6 space-y-4 max-w-lg mx-auto">
            <ScrollReveal direction="up" delay={0}>
              <motion.button
                type="button"
                whileTap={{ scale: 0.985 }}
                onClick={() => setInViewSection(true)}
                className="w-full text-left rounded-2xl border border-indigo-200 dark:border-indigo-500/30 bg-gradient-to-r from-indigo-50 via-purple-50 to-sky-50 dark:from-indigo-950/60 dark:via-purple-950/50 dark:to-slate-900 p-5 shadow-sm hover:shadow-md transition-all flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shrink-0">
                    <Eye size={22} />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-foreground">View Events</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {isBn
                        ? `${totalEventsCount}টি ইভেন্ট`
                        : `${totalEventsCount} ${totalEventsCount === 1 ? 'Event' : 'Events'}`}
                    </p>
                  </div>
                </div>
                <ChevronRight size={20} className="text-indigo-500 shrink-0" />
              </motion.button>
            </ScrollReveal>

            <ScrollReveal direction="up" delay={0.07}>
              <motion.button
                type="button"
                whileTap={canEditCurrentTab ? { scale: 0.985 } : undefined}
                onClick={() => openAddSheet()}
                disabled={!canEditCurrentTab}
                className={cn(
                  'w-full text-left rounded-2xl border p-5 shadow-sm transition-all flex items-center justify-between gap-4',
                  canEditCurrentTab
                    ? 'border-emerald-200 dark:border-emerald-500/30 bg-gradient-to-r from-emerald-50 via-teal-50 to-cyan-50 dark:from-emerald-950/50 dark:via-teal-950/40 dark:to-slate-900 hover:shadow-md'
                    : 'border-border bg-secondary/40 opacity-60 cursor-not-allowed',
                )}
              >
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-md shrink-0">
                    <Plus size={22} />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-foreground">Add Events</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {isBn
                        ? 'সাবজেক্ট ও সাল দিয়ে নতুন ঘটনা যোগ করুন'
                        : 'Add a new year-wise event under a subject'}
                    </p>
                  </div>
                </div>
                <ChevronRight size={20} className="text-emerald-500 shrink-0" />
              </motion.button>
            </ScrollReveal>
          </div>
        ) : (
          <div key={`view-${activeTab}`} className="px-4 pt-4 space-y-3 max-w-2xl mx-auto">
            {subjects.length === 0 ? (
              <div className="text-center py-16 px-4 text-muted-foreground">
                <BookOpen size={44} className="mx-auto mb-3 opacity-35" />
                <p className="font-semibold text-base">
                  {isBn ? 'কোনো সাবজেক্ট পাওয়া যায়নি' : 'No subjects found'}
                </p>
                <p className="text-xs mt-1">
                  {isBn
                    ? 'প্রথমে Subjects সেকশনে সাবজেক্ট যোগ করুন।'
                    : 'Add subjects in the Subjects section first.'}
                </p>
              </div>
            ) : (
              subjects.map((subj, idx) => {
                const subjMap = eventoData[subj.id] ?? {};
                const yearCount = Object.keys(subjMap).filter(y => (subjMap[y]?.length ?? 0) > 0).length;
                const eventCount = Object.values(subjMap).reduce((sum, list) => sum + list.length, 0);
                const accent = CARD_ACCENTS[idx % CARD_ACCENTS.length];

                return (
                  <ScrollReveal key={subj.id} direction="up" delay={idx * 0.06}>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.985 }}
                      onClick={() => {
                        setViewSubjectId(subj.id);
                        setSearchQuery('');
                        setEditingItem(null);
                      }}
                      className={cn(
                        'w-full text-left bg-gradient-to-r border rounded-2xl p-4 shadow-sm hover:shadow-md transition-all flex items-center justify-between gap-3',
                        accent,
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-white/70 dark:bg-white/10 flex items-center justify-center shrink-0">
                          <CalendarClock size={18} className="text-primary" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-bold text-foreground text-base truncate">{subj.title}</h3>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {loaded
                              ? isBn
                                ? `${yearCount}টি সাল • ${eventCount}টি ইভেন্ট`
                                : `${yearCount} ${yearCount === 1 ? 'year' : 'years'} • ${eventCount} ${eventCount === 1 ? 'event' : 'events'}`
                              : isBn
                                ? 'লোড হচ্ছে...'
                                : 'Loading...'}
                          </p>
                        </div>
                      </div>
                      <ChevronRight size={18} className="text-muted-foreground shrink-0" />
                    </motion.button>
                  </ScrollReveal>
                );
              })
            )}
          </div>
        )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* ── View Evento A4 Page Modal ── */}
      <AnimatePresence>
        {viewSubjectId && viewedSubject && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
            onClick={() => {
              setViewSubjectId(null);
              setSearchQuery('');
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              onClick={e => e.stopPropagation()}
              className="w-full max-w-3xl h-[92dvh] bg-card border border-border/70 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            >
              {/* Modal Top Toolbar */}
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border/60 bg-secondary/40 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <CalendarClock size={18} className="text-primary shrink-0" />
                  <h2 className="font-bold text-sm sm:text-base text-foreground truncate">
                    {viewedSubject.title} — Events
                  </h2>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canEditCurrentTab && (
                    <button
                      type="button"
                      onClick={() => openAddSheet(viewedSubject.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90"
                    >
                      <Plus size={13} />
                      <span className="hidden sm:inline">{isBn ? 'যোগ করুন' : 'Add'}</span>
                    </button>
                  )}
                  {canCopyEvento && (
                    <button
                      type="button"
                      onClick={handleCopyAll}
                      title={isBn ? 'কপি করুন' : 'Copy'}
                      className="p-2 rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {copied ? <CheckCheck size={16} className="text-emerald-500" /> : <Copy size={16} />}
                    </button>
                  )}
                  {canDownloadCurrentTab && (
                    <button
                      type="button"
                      onClick={handleDownloadPdf}
                      title={isBn ? 'PDF ডাউনলোড' : 'Download PDF'}
                      className="p-2 rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <FileDown size={16} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setViewSubjectId(null);
                      setSearchQuery('');
                    }}
                    className="p-2 rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Search Bar */}
              <div className="px-4 py-2.5 border-b border-border/40 bg-background/60 shrink-0">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder={isBn ? 'সাল বা ঘটনা খুঁজুন...' : 'Search year or event...'}
                    className="w-full pl-9 pr-8 py-2 rounded-xl border border-border bg-background text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              </div>

              {/* A4 Sheet Area */}
              <div className="flex-1 overflow-y-auto bg-slate-200/70 dark:bg-slate-950/70 p-1.5 sm:p-6">
                <div className="mx-auto max-w-[794px] min-h-full bg-white text-slate-900 rounded-xl shadow-lg border border-slate-200 p-2.5 sm:p-8">
                  <div className="flex items-center justify-between border-b-2 border-slate-200 pb-3 mb-5">
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                      {viewedSubject.title}
                    </h3>
                    <span className="text-xs font-semibold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-full">
                      A4 Events Sheet
                    </span>
                  </div>

                  {sortedYearGroups.length === 0 ? (
                    <div className="text-center py-14 text-slate-500">
                      <CalendarClock size={38} className="mx-auto mb-2.5 opacity-40" />
                      <p className="text-sm font-medium">
                        {searchQuery
                          ? isBn
                            ? 'খোঁজার সাথে মিলছে এমন কোনো ইভেন্ট নেই'
                            : 'No matching events found'
                          : isBn
                            ? 'এই সাবজেক্টে এখনো কোনো ইভেন্ট যোগ করা হয়নি'
                            : 'No events added for this subject yet'}
                      </p>
                      {canEditCurrentTab && !searchQuery && (
                        <button
                          type="button"
                          onClick={() => openAddSheet(viewedSubject.id)}
                          className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700"
                        >
                          <Plus size={14} />
                          <span>Add Events</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] sm:min-w-0 border-collapse border border-slate-300 text-sm">
                        <thead>
                          <tr className="bg-indigo-50 text-indigo-950">
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold whitespace-nowrap w-44 sm:w-48">
                              {isBn ? 'সাল' : 'Year'}
                            </th>
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold min-w-[340px] sm:min-w-0">
                              {isBn ? 'ঘটনাবলি' : 'Events'}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {sortedYearGroups.map(group =>
                            group.events.map((ev, idx) => {
                              const isEditingThis =
                                editingItem?.year === group.year && editingItem?.id === ev.id;
                              return (
                                <tr key={`${group.year}-${ev.id}`} className="align-top hover:bg-slate-50/70">
                                  {idx === 0 && (
                                    <td
                                      rowSpan={group.events.length}
                                      className="border border-slate-300 px-2.5 sm:px-3 py-3 font-bold text-indigo-900 bg-slate-50/80 whitespace-nowrap"
                                    >
                                      {editingYear?.oldYear === group.year ? (
                                        <div className="flex flex-col gap-1.5 min-w-[96px]">
                                          <input
                                            type="text"
                                            inputMode="numeric"
                                            maxLength={4}
                                            value={editingYear.newYear}
                                            onChange={e =>
                                              setEditingYear({
                                                ...editingYear,
                                                newYear: e.target.value.replace(/[^0-9]/g, ''),
                                              })
                                            }
                                            autoFocus
                                            className="w-full px-1.5 py-1 rounded border border-indigo-400 bg-white text-indigo-950 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                          />
                                          <div className="flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={() => setEditingYear({ ...editingYear, newEra: 'AD' })}
                                              className={cn(
                                                'flex-1 px-1 py-0.5 rounded text-[10px] font-bold border transition-colors',
                                                editingYear.newEra === 'AD'
                                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                                  : 'bg-white text-slate-600 border-slate-300',
                                              )}
                                            >
                                              {isBn ? 'খ্রি.' : 'AD'}
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setEditingYear({ ...editingYear, newEra: 'BC' })}
                                              className={cn(
                                                'flex-1 px-1 py-0.5 rounded text-[10px] font-bold border transition-colors',
                                                editingYear.newEra === 'BC'
                                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                                  : 'bg-white text-slate-600 border-slate-300',
                                              )}
                                            >
                                              {isBn ? 'খ্রি.পূ.' : 'BC'}
                                            </button>
                                          </div>
                                          <div className="flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={handleSaveEditedYear}
                                              title={isBn ? 'সেভ' : 'Save'}
                                              className="p-1 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                                            >
                                              <Check size={11} />
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setEditingYear(null)}
                                              title={isBn ? 'বাতিল' : 'Cancel'}
                                              className="p-1 rounded bg-slate-200 text-slate-700 hover:bg-slate-300"
                                            >
                                              <X size={11} />
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <div className="flex items-center justify-between gap-2">
                                          <span>{group.displayLabel}</span>
                                          {(canEditCurrentTab || canDeleteCurrentTab) && (
                                            <div className="flex items-center gap-0.5 shrink-0 opacity-80">
                                              {canEditCurrentTab && (
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    const parsed = parseYearKey(group.year);
                                                    setEditingYear({
                                                      oldYear: group.year,
                                                      newYear: String(parsed.num),
                                                      newEra: parsed.era,
                                                    });
                                                  }}
                                                  title={isBn ? 'সাল এডিট করুন' : 'Edit year'}
                                                  className="p-1 rounded hover:bg-indigo-100 text-slate-500 hover:text-indigo-700"
                                                >
                                                  <Pencil size={12} />
                                                </button>
                                              )}
                                              {canDeleteCurrentTab && (
                                                <button
                                                  type="button"
                                                  onClick={() => setConfirmDeleteYear(group.year)}
                                                  title={isBn ? 'সাল ও এর সব ইভেন্ট ডিলিট করুন' : 'Delete year'}
                                                  className="p-1 rounded hover:bg-red-100 text-slate-500 hover:text-red-600"
                                                >
                                                  <Trash2 size={12} />
                                                </button>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </td>
                                  )}
                                  <td className="border border-slate-300 px-3 py-3 min-w-[340px] sm:min-w-0">
                                    <div className="group flex items-start gap-2">
                                      <span className="font-bold text-indigo-600 shrink-0 tabular-nums">
                                        {idx + 1}.
                                      </span>
                                      {isEditingThis ? (
                                        <div className="flex-1 space-y-2">
                                          <textarea
                                            value={editingItem.text}
                                            onChange={e =>
                                              setEditingItem({ ...editingItem, text: e.target.value })
                                            }
                                            rows={3}
                                            className="w-full p-2 rounded-lg border border-indigo-400 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                                          />
                                          <div className="flex items-center gap-2">
                                            <button
                                              type="button"
                                              onClick={handleSaveEditedEvent}
                                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                                            >
                                              <Check size={12} /> {isBn ? 'সেভ' : 'Save'}
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setEditingItem(null)}
                                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-300"
                                            >
                                              {isBn ? 'বাতিল' : 'Cancel'}
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <>
                                          <p className="flex-1 text-slate-800 leading-relaxed whitespace-pre-wrap break-words">
                                            {ev.text}
                                          </p>
                                          {(canEditCurrentTab || canDeleteCurrentTab) && (
                                            <div className="flex items-center gap-1 shrink-0 opacity-80">
                                              {canEditCurrentTab && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setEditingItem({
                                                      year: group.year,
                                                      id: ev.id,
                                                      text: ev.text,
                                                    })
                                                  }
                                                  title={isBn ? 'এডিট' : 'Edit'}
                                                  className="p-1 rounded hover:bg-indigo-100 text-slate-500 hover:text-indigo-700"
                                                >
                                                  <Pencil size={13} />
                                                </button>
                                              )}
                                              {canDeleteCurrentTab && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setConfirmDeleteEvent({
                                                      year: group.year,
                                                      id: ev.id,
                                                      text: ev.text,
                                                    })
                                                  }
                                                  title={isBn ? 'ডিলিট' : 'Delete'}
                                                  className="p-1 rounded hover:bg-red-100 text-slate-500 hover:text-red-600"
                                                >
                                                  <Trash2 size={13} />
                                                </button>
                                              )}
                                            </div>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            }),
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Add Evento Bottom Sheet (~70% Screen) ── */}
      <AnimatePresence>
        {addSheetOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setAddSheetOpen(false)}
              className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs"
            />
            <div className="fixed inset-x-0 bottom-0 z-50 max-w-lg mx-auto pointer-events-none">
              <motion.div
                initial={{ y: '100%' }}
                animate={{ y: 0 }}
                exit={{ y: '100%' }}
                transition={{ type: 'spring', damping: 28, stiffness: 320 }}
                onClick={e => e.stopPropagation()}
                className="pointer-events-auto h-[70dvh] bg-card border-t-2 border-x-2 border-indigo-500/70 rounded-t-3xl shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="flex items-center justify-between px-5 py-4 border-b border-border/50 shrink-0">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-full bg-primary/10 text-primary">
                      <CalendarClock size={18} />
                    </div>
                    <h2 className="font-bold text-base text-foreground">Add Events</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    {canPasteEvento && (
                      <button
                        type="button"
                        onClick={handlePasteEvento}
                        disabled={saving}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 text-xs font-semibold transition-colors disabled:opacity-50"
                        title={isBn ? 'কপি করা ইভেন্ট পেস্ট করুন' : 'Paste copied events'}
                      >
                        <ClipboardPaste size={14} />
                        <span>{isBn ? 'পেস্ট' : 'Paste'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setAddSheetOpen(false)}
                      className="p-1.5 rounded-full text-muted-foreground hover:bg-secondary"
                    >
                      <X size={18} />
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
                  {/* Top Row: Select Subject, Year, and Era (AD / BC) */}
                  <div className="grid grid-cols-12 gap-2.5 shrink-0">
                    <div className="col-span-5 relative" ref={subjectDropdownRef}>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5 truncate">
                        {isBn ? 'সাবজেক্ট' : 'Select Subject'}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setSubjectDropdownOpen(o => !o);
                          setEraDropdownOpen(false);
                        }}
                        className="w-full h-11 px-3 rounded-xl border border-border bg-background text-xs sm:text-sm text-foreground flex items-center justify-between gap-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40 hover:border-primary/50 transition-colors"
                      >
                        <span className={cn('truncate', !selectedSubjectObj && 'text-muted-foreground/45')}>
                          {selectedSubjectObj
                            ? selectedSubjectObj.title
                            : isBn
                              ? 'সিলেক্ট'
                              : 'Select'}
                        </span>
                        <ChevronDown
                          size={15}
                          className={cn(
                            'text-muted-foreground shrink-0 transition-transform duration-200',
                            subjectDropdownOpen && 'rotate-180 text-primary',
                          )}
                        />
                      </button>

                      <AnimatePresence>
                        {subjectDropdownOpen && (
                          <motion.div
                            initial={{ opacity: 0, y: -4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.15 }}
                            className="absolute left-0 right-0 mt-1.5 z-30 rounded-xl border border-border bg-card shadow-xl max-h-52 overflow-y-auto py-1 min-w-[160px]"
                          >
                            {subjects.length === 0 ? (
                              <div className="px-3.5 py-2.5 text-xs text-muted-foreground">
                                {isBn ? 'কোনো সাবজেক্ট নেই' : 'No subjects'}
                              </div>
                            ) : (
                              subjects.map(s => {
                                const isSel = s.id === selectedSubjectId;
                                return (
                                  <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => {
                                      setSelectedSubjectId(s.id);
                                      setSubjectDropdownOpen(false);
                                    }}
                                    className={cn(
                                      'w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 transition-colors',
                                      isSel
                                        ? 'bg-primary/10 text-primary font-semibold'
                                        : 'text-foreground hover:bg-secondary/70',
                                    )}
                                  >
                                    <span className="truncate">{s.title}</span>
                                    {isSel && <Check size={14} className="shrink-0 text-primary" />}
                                  </button>
                                );
                              })
                            )}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>

                    <div className="col-span-3">
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5 truncate">
                        {isBn ? 'সাল লিখুন' : 'Type year'}
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        value={yearInput}
                        onChange={e => setYearInput(e.target.value.replace(/[^0-9]/g, ''))}
                        placeholder="1947"
                        className="w-full h-11 px-2.5 rounded-xl border border-border bg-background text-xs sm:text-sm text-foreground font-semibold placeholder:font-normal placeholder:text-muted-foreground/45 focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                    </div>

                    <div className="col-span-4 relative" ref={eraDropdownRef}>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5 truncate">
                        {isBn ? 'সিলেক্ট (AD/BC)' : 'Select (AD/BC)'}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setEraDropdownOpen(o => !o);
                          setSubjectDropdownOpen(false);
                        }}
                        className="w-full h-11 px-2.5 rounded-xl border border-border bg-background text-xs sm:text-sm text-foreground flex items-center justify-between gap-1 focus:outline-none focus:ring-2 focus:ring-primary/40 hover:border-primary/50 transition-colors"
                      >
                        <span className={cn('truncate', !eraInput && 'text-muted-foreground/45')}>
                          {eraInput === 'AD'
                            ? 'খ্রিষ্টাব্দ (AD)'
                            : eraInput === 'BC'
                              ? 'খ্রিস্টপূর্ব (BC)'
                              : isBn
                                ? 'সিলেক্ট'
                                : 'Select'}
                        </span>
                        <ChevronDown
                          size={15}
                          className={cn(
                            'text-muted-foreground shrink-0 transition-transform duration-200',
                            eraDropdownOpen && 'rotate-180 text-primary',
                          )}
                        />
                      </button>

                      <AnimatePresence>
                        {eraDropdownOpen && (
                          <motion.div
                            initial={{ opacity: 0, y: -4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.15 }}
                            className="absolute right-0 mt-1.5 z-30 rounded-xl border border-border bg-card shadow-xl py-1 min-w-[155px]"
                          >
                            {(['AD', 'BC'] as EventEra[]).map(eraOpt => {
                              const isSel = eraInput === eraOpt;
                              const label =
                                eraOpt === 'AD'
                                  ? 'খ্রিষ্টাব্দ (AD)'
                                  : 'খ্রিস্টপূর্ব (BC)';
                              return (
                                <button
                                  key={eraOpt}
                                  type="button"
                                  onClick={() => {
                                    setEraInput(eraOpt);
                                    setEraDropdownOpen(false);
                                  }}
                                  className={cn(
                                    'w-full px-3.5 py-2.5 text-left text-xs sm:text-sm flex items-center justify-between gap-2 transition-colors',
                                    isSel
                                      ? 'bg-primary/10 text-primary font-semibold'
                                      : 'text-foreground hover:bg-secondary/70',
                                  )}
                                >
                                  <span className="whitespace-nowrap">{label}</span>
                                  {isSel && <Check size={14} className="shrink-0 text-primary" />}
                                </button>
                              );
                            })}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>

                  {/* Large Event Description Box with auto line-wrap */}
                  <div className="flex-1 flex flex-col min-h-[160px]">
                    <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                      {isBn ? 'ঘটনার বিবরণ (Event)' : 'Event Description'}
                    </label>
                    <textarea
                      value={eventText}
                      onChange={e => setEventText(e.target.value)}
                      placeholder={
                        isBn
                          ? 'উক্ত সালে এই সাবজেক্টের গুরুত্বপূর্ণ ঘটনাটি এখানে লিখুন...'
                          : 'Write the event related to this subject and year...'
                      }
                      wrap="soft"
                      className="flex-1 w-full p-3.5 rounded-2xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground/45 leading-relaxed whitespace-pre-wrap break-words focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                    />
                  </div>
                </div>

                <div className="p-4 border-t border-border/50 bg-secondary/20 flex gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => setAddSheetOpen(false)}
                    className="flex-1 py-3 rounded-xl bg-secondary text-secondary-foreground text-sm font-semibold hover:bg-secondary/80"
                  >
                    {isBn ? 'বাতিল' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveNewEvent}
                    disabled={saving}
                    className="flex-1 py-3 rounded-xl bg-primary text-primary-foreground text-sm font-bold shadow-md hover:opacity-90 disabled:opacity-60"
                  >
                    {saving ? (isBn ? 'সেভ হচ্ছে...' : 'Saving...') : isBn ? 'সেভ করুন' : 'Save'}
                  </button>
                </div>
              </motion.div>
            </div>
          </>
        )}
      </AnimatePresence>

      {/* Delete Single Event Confirmation Modal */}
      <ConfirmModal
        isOpen={!!confirmDeleteEvent}
        onClose={() => setConfirmDeleteEvent(null)}
        onConfirm={() => {
          if (confirmDeleteEvent) {
            void handleDeleteEvent(confirmDeleteEvent.year, confirmDeleteEvent.id);
          }
        }}
        title={isBn ? 'ইভেন্ট ডিলিট করবেন ?' : 'Delete Event ?'}
        message={
          confirmDeleteEvent
            ? isBn
              ? `আপনি কি নিশ্চিত যে "${formatYearDisplay(confirmDeleteEvent.year, isBn)}" সালের এই ইভেন্টটি মুছে ফেলতে চান?`
              : `Are you sure you want to delete this event from ${formatYearDisplay(confirmDeleteEvent.year, isBn)}?`
            : ''
        }
        confirmText={isBn ? 'ডিলিট' : 'Delete'}
        cancelText={isBn ? 'বাতিল' : 'Cancel'}
        isDanger
      />

      {/* Delete Whole Year Confirmation Modal */}
      <ConfirmModal
        isOpen={!!confirmDeleteYear}
        onClose={() => setConfirmDeleteYear(null)}
        onConfirm={() => {
          if (confirmDeleteYear) {
            void handleDeleteYear(confirmDeleteYear);
          }
        }}
        title={isBn ? 'সাল ডিলিট করবেন ?' : 'Delete Year ?'}
        message={
          confirmDeleteYear
            ? isBn
              ? `আপনি কি নিশ্চিত যে "${formatYearDisplay(confirmDeleteYear, isBn)}" এবং এর ভেতরের সব ইভেন্ট মুছে ফেলতে চান?`
              : `Are you sure you want to delete ${formatYearDisplay(confirmDeleteYear, isBn)} and all its events?`
            : ''
        }
        confirmText={isBn ? 'ডিলিট' : 'Delete'}
        cancelText={isBn ? 'বাতিল' : 'Cancel'}
        isDanger
      />
    </Layout>
  );
}

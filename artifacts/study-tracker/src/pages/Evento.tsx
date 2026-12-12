import React, { useEffect, useMemo, useState } from 'react';
import { Layout } from '@/components/Layout';
import { useStudy } from '@/context/StudyContext';
import { useAuth } from '@/context/AuthContext';
import { useCourse } from '@/context/CourseContext';
import { useAdmin } from '@/context/AdminContext';
import { useLang } from '@/context/LangContext';
import { db } from '@/lib/firebase';
import { setDoc } from '@/lib/saveStatus';
import { exportHtmlToPdf } from '@/lib/pdfExport';
import { useBackHandler } from '@/lib/backHandler';
import { cn, CARD_ACCENTS } from '@/lib/utils';
import { doc, onSnapshot } from 'firebase/firestore';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CalendarClock,
  Plus,
  Eye,
  BookOpen,
  Search,
  FileDown,
  Copy,
  CheckCheck,
  Pencil,
  Trash2,
  X,
  Check,
  ChevronRight,
  Lock,
} from 'lucide-react';
import { toast } from 'sonner';

export interface EventoItem {
  id: string;
  text: string;
  createdAt: number;
}

// subjectId -> yearStr -> EventoItem[]
export type EventoStore = Record<string, Record<string, EventoItem[]>>;

function localEventoKey(email: string, courseId: string): string {
  return `@study_evento_v1_${email}_${courseId}`;
}

function loadLocalEvento(email: string, courseId: string): EventoStore {
  try {
    const raw = localStorage.getItem(localEventoKey(email, courseId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as EventoStore) : {};
  } catch {
    return {};
  }
}

function saveLocalEvento(email: string, courseId: string, data: EventoStore): void {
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

export function Evento() {
  const { subjects } = useStudy();
  const { user } = useAuth();
  const { activeCourseId, sharedCoursesMeta } = useCourse();
  const { isAdmin, appContact } = useAdmin();
  const { lang } = useLang();
  const isBn = lang === 'bn';

  const activeSharedMeta = activeCourseId ? sharedCoursesMeta[activeCourseId] : undefined;
  const canEditEvento = !activeSharedMeta || activeSharedMeta.permissions.editNotes === true;
  const canDeleteEvento = !activeSharedMeta || activeSharedMeta.permissions.deleteNotes === true;
  const canDownloadEvento = !activeSharedMeta || activeSharedMeta.permissions.downloadNotes === true;
  const canCopyEvento = !activeSharedMeta || activeSharedMeta.permissions.copyNotes === true;

  const [mode, setMode] = useState<'view' | 'add'>('view');
  const [eventoData, setEventoData] = useState<EventoStore>({});
  const [loaded, setLoaded] = useState(false);

  // Add Evento bottom sheet (~70% screen)
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [yearInput, setYearInput] = useState<string>('');
  const [eventText, setEventText] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // View Evento A4 Page modal
  const [viewSubjectId, setViewSubjectId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [editingItem, setEditingItem] = useState<{ year: string; id: string; text: string } | null>(null);

  useBackHandler(addSheetOpen, () => setAddSheetOpen(false));
  useBackHandler(!!viewSubjectId && !editingItem && !addSheetOpen, () => {
    setViewSubjectId(null);
    setSearchQuery('');
  });
  useBackHandler(!!editingItem, () => setEditingItem(null));

  const email = user?.email ?? '';

  // Load & subscribe to Firestore users/{uid}/eventoData/{courseId}
  useEffect(() => {
    if (!user?.id || !activeCourseId) {
      setEventoData({});
      setLoaded(false);
      return;
    }
    const localCached = loadLocalEvento(email, activeCourseId);
    setEventoData(localCached);

    const ref = doc(db, 'users', user.id, 'eventoData', activeCourseId);
    const unsub = onSnapshot(
      ref,
      snap => {
        if (snap.exists()) {
          const d = snap.data() as { subjectEvents?: EventoStore };
          const remote = d.subjectEvents && typeof d.subjectEvents === 'object' ? d.subjectEvents : {};
          setEventoData(remote);
          saveLocalEvento(email, activeCourseId, remote);
        }
        setLoaded(true);
      },
      () => {
        setLoaded(true);
      },
    );
    return unsub;
  }, [user?.id, activeCourseId, email]);

  const persistEvento = async (next: EventoStore) => {
    setEventoData(next);
    if (!user?.id || !activeCourseId) return;
    saveLocalEvento(email, activeCourseId, next);
    const ref = doc(db, 'users', user.id, 'eventoData', activeCourseId);
    await setDoc(ref, { subjectEvents: next, updatedAt: Date.now() }, { merge: false });
  };

  const openAddSheet = (preselectSubjectId?: string) => {
    if (!canEditEvento) {
      toast.error(isBn ? 'আপনার ইভেন্ট যোগ করার অনুমতি নেই' : 'You do not have permission to add events');
      return;
    }
    setSelectedSubjectId(preselectSubjectId || viewSubjectId || subjects[0]?.id || '');
    setYearInput('');
    setEventText('');
    setAddSheetOpen(true);
  };

  const handleSaveNewEvent = async () => {
    if (!canEditEvento) return;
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
    if (!cleanText) {
      toast.error(isBn ? 'অনুগ্রহ করে ঘটনাটি লিখুন' : 'Please enter the event description');
      return;
    }

    setSaving(true);
    try {
      const existingSubject = eventoData[subjId] ?? {};
      const existingYearEvents = existingSubject[cleanYear] ?? [];
      const newItem: EventoItem = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        text: cleanText,
        createdAt: Date.now(),
      };
      const next: EventoStore = {
        ...eventoData,
        [subjId]: {
          ...existingSubject,
          [cleanYear]: [...existingYearEvents, newItem],
        },
      };
      await persistEvento(next);
      setAddSheetOpen(false);
      setEventText('');
      setYearInput('');
      toast.success(isBn ? 'ইভেন্ট সফলভাবে সেভ হয়েছে' : 'Event saved successfully');
    } catch {
      toast.error(isBn ? 'ইভেন্ট সেভ করতে সমস্যা হয়েছে' : 'Failed to save event');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditedEvent = async () => {
    if (!viewSubjectId || !editingItem || !canEditEvento) return;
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
    if (!viewSubjectId || !canDeleteEvento) return;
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

  const viewedSubject = useMemo(
    () => subjects.find(s => s.id === viewSubjectId) ?? null,
    [subjects, viewSubjectId],
  );

  // Sorted descending by year (e.g. 2020 above 2018)
  const sortedYearGroups = useMemo(() => {
    if (!viewSubjectId) return [];
    const subjMap = eventoData[viewSubjectId] ?? {};
    const q = searchQuery.trim().toLowerCase();
    return Object.entries(subjMap)
      .map(([year, events]) => ({
        year,
        yearNum: Number(year) || 0,
        events: q
          ? events.filter(ev => ev.text.toLowerCase().includes(q) || year.includes(q))
          : events,
      }))
      .filter(group => group.events.length > 0)
      .sort((a, b) => b.yearNum - a.yearNum);
  }, [viewSubjectId, eventoData, searchQuery]);

  const handleCopyAll = async () => {
    if (!canCopyEvento || !viewedSubject) return;
    const lines: string[] = [`${viewedSubject.title} — Evento`, ''];
    for (const group of sortedYearGroups) {
      lines.push(`[${group.year}]`);
      group.events.forEach((ev, idx) => {
        lines.push(`${idx + 1}. ${ev.text}`);
      });
      lines.push('');
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n').trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast.success(isBn ? 'কপি করা হয়েছে' : 'Copied to clipboard');
    } catch {
      toast.error(isBn ? 'কপি করা যায়নি' : 'Copy failed');
    }
  };

  const handleDownloadPdf = () => {
    if (!canDownloadEvento || !viewedSubject) return;
    const safeTitle = escapeHtml(`${viewedSubject.title} — Evento`);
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
      .map(group => {
        const eventsHtml = group.events
          .map(
            (ev, idx) =>
              `<div class="ev-item"><span class="ev-num">${idx + 1}.</span><span class="ev-text">${escapeHtml(ev.text).replace(/\n/g, '<br/>')}</span></div>`,
          )
          .join('');
        return `<tr><td class="year-cell">${escapeHtml(group.year)}</td><td class="events-cell">${eventsHtml}</td></tr>`;
      })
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
  td.year-cell { width:100px; font-weight:700; color:#312e81; background:#f8fafc; white-space:nowrap; }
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

    exportHtmlToPdf(html, `${viewedSubject.title} Evento`);
  };

  return (
    <Layout>
      <div className="min-h-[100dvh] pb-24">
        {/* Header */}
        <div className="sticky top-0 z-20 gradient-header px-5 pt-4 pb-4 shadow-lg">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-2xl bg-white/15 backdrop-blur-sm border border-white/25 flex items-center justify-center shrink-0">
                <CalendarClock size={20} className="text-white" />
              </div>
              <div className="min-w-0">
                <h1 className="text-xl font-bold text-white leading-tight truncate">Evento</h1>
                <p className="text-xs text-white/80 truncate">
                  {isBn ? 'সাল ভিত্তিক গুরুত্বপূর্ণ ঘটনাবলি' : 'Subject-wise timeline of key events'}
                </p>
              </div>
            </div>
            {!canEditEvento && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/15 text-white text-[11px] font-semibold">
                <Lock size={11} />
                {isBn ? 'শুধু দেখা' : 'Read only'}
              </span>
            )}
          </div>

          {/* Two primary options: View Evento & Add Evento */}
          <div className="grid grid-cols-2 gap-2.5 mt-4">
            <button
              type="button"
              onClick={() => setMode('view')}
              className={cn(
                'flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-bold transition-all',
                mode === 'view'
                  ? 'bg-white text-indigo-700 shadow-md'
                  : 'bg-white/15 text-white hover:bg-white/25 border border-white/20',
              )}
            >
              <Eye size={16} />
              <span>View Evento</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('add');
                openAddSheet();
              }}
              disabled={!canEditEvento}
              className={cn(
                'flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-bold transition-all',
                !canEditEvento
                  ? 'bg-white/10 text-white/40 cursor-not-allowed'
                  : mode === 'add' && addSheetOpen
                    ? 'bg-white text-indigo-700 shadow-md'
                    : 'bg-white/15 text-white hover:bg-white/25 border border-white/20',
              )}
            >
              <Plus size={16} />
              <span>Add Evento</span>
            </button>
          </div>
        </div>

        {/* Subject Cards List */}
        <div className="px-4 pt-4 space-y-3 max-w-2xl mx-auto">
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
                <motion.button
                  key={subj.id}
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
              );
            })
          )}
        </div>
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
                    {viewedSubject.title} — Evento
                  </h2>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canEditEvento && (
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
                  {canDownloadEvento && (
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
              <div className="flex-1 overflow-y-auto bg-slate-200/70 dark:bg-slate-950/70 p-3 sm:p-6">
                <div className="mx-auto max-w-[794px] min-h-full bg-white text-slate-900 rounded-xl shadow-lg border border-slate-200 p-4 sm:p-8">
                  <div className="flex items-center justify-between border-b-2 border-slate-200 pb-3 mb-5">
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                      {viewedSubject.title}
                    </h3>
                    <span className="text-xs font-semibold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-full">
                      A4 Evento Sheet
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
                      {canEditEvento && !searchQuery && (
                        <button
                          type="button"
                          onClick={() => openAddSheet(viewedSubject.id)}
                          className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700"
                        >
                          <Plus size={14} />
                          <span>Add Evento</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse border border-slate-300 text-sm">
                        <thead>
                          <tr className="bg-indigo-50 text-indigo-950">
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold w-24 sm:w-28">
                              {isBn ? 'সাল' : 'Year'}
                            </th>
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold">
                              {isBn ? 'ঘটনাবলি' : 'Events'}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {sortedYearGroups.map(group => (
                            <tr key={group.year} className="align-top hover:bg-slate-50/70">
                              <td className="border border-slate-300 px-3 py-3 font-bold text-indigo-900 bg-slate-50/80 whitespace-nowrap">
                                {group.year}
                              </td>
                              <td className="border border-slate-300 px-3 py-3 space-y-2.5">
                                {group.events.map((ev, idx) => {
                                  const isEditingThis =
                                    editingItem?.year === group.year && editingItem?.id === ev.id;
                                  return (
                                    <div key={ev.id} className="group flex items-start gap-2">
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
                                          {(canEditEvento || canDeleteEvento) && (
                                            <div className="flex items-center gap-1 shrink-0 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                              {canEditEvento && (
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
                                              {canDeleteEvento && (
                                                <button
                                                  type="button"
                                                  onClick={() => handleDeleteEvent(group.year, ev.id)}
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
                                  );
                                })}
                              </td>
                            </tr>
                          ))}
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
                    <h2 className="font-bold text-base text-foreground">Add Evento</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAddSheetOpen(false)}
                    className="p-1.5 rounded-full text-muted-foreground hover:bg-secondary"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
                  {/* Top Row: Select Subject & Year side by side */}
                  <div className="grid grid-cols-12 gap-3 shrink-0">
                    <div className="col-span-7">
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                        {isBn ? 'সাবজেক্ট সিলেক্ট করুন' : 'Select Subject'}
                      </label>
                      <select
                        value={selectedSubjectId}
                        onChange={e => setSelectedSubjectId(e.target.value)}
                        className="w-full h-11 px-3 rounded-xl border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                      >
                        <option value="">{isBn ? '-- সিলেক্ট --' : '-- Select --'}</option>
                        {subjects.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="col-span-5">
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                        {isBn ? 'সাল (Year)' : 'Year'}
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        value={yearInput}
                        onChange={e => setYearInput(e.target.value.replace(/[^0-9]/g, ''))}
                        placeholder="1947"
                        className="w-full h-11 px-3 rounded-xl border border-border bg-background text-sm text-foreground font-semibold focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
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
                      className="flex-1 w-full p-3.5 rounded-2xl border border-border bg-background text-sm text-foreground leading-relaxed whitespace-pre-wrap break-words focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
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
    </Layout>
  );
}

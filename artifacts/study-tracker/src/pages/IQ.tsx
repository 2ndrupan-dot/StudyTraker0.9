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
  Brain,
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
  HelpCircle,
  MessageSquareText,
} from 'lucide-react';
import { toast } from 'sonner';

export interface IQItem {
  id: string;
  question: string;
  answer: string;
  createdAt: number;
}

// subjectId -> IQItem[]
export type IQStore = Record<string, IQItem[]>;
export type ActiveIQTab = 'course' | 'personal' | 'extra';
interface AllIQStores {
  course: IQStore;
  personal: IQStore;
  extra: IQStore;
}

const EMPTY_ALL_IQ: AllIQStores = { course: {}, personal: {}, extra: {} };

function localIQKey(email: string, courseId: string): string {
  return `@study_iq_v1_${email}_${courseId}`;
}

function loadLocalIQ(email: string, courseId: string): AllIQStores {
  try {
    const raw = localStorage.getItem(localIQKey(email, courseId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AllIQStores>;
      return {
        course: parsed.course && typeof parsed.course === 'object' ? parsed.course : {},
        personal: parsed.personal && typeof parsed.personal === 'object' ? parsed.personal : {},
        extra: parsed.extra && typeof parsed.extra === 'object' ? parsed.extra : {},
      };
    }
    return EMPTY_ALL_IQ;
  } catch {
    return EMPTY_ALL_IQ;
  }
}

function saveLocalIQ(email: string, courseId: string, data: AllIQStores): void {
  try {
    localStorage.setItem(localIQKey(email, courseId), JSON.stringify(data));
  } catch { /* ignore quota */ }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function IQ() {
  const { subjects } = useStudy();
  const { user } = useAuth();
  const { activeCourseId, sharedCoursesMeta } = useCourse();
  const { isAdmin, appContact } = useAdmin();
  const { lang } = useLang();
  const isBn = lang === 'bn';

  const activeSharedMeta = activeCourseId ? sharedCoursesMeta[activeCourseId] : undefined;
  const isSharedCourse = !!activeSharedMeta;
  const canViewCourseIQ = isAdmin || isSharedCourse;
  const isCourseIQReadOnly = isSharedCourse;

  const [activeTab, setActiveTab] = useState<ActiveIQTab>('personal');
  useEffect(() => {
    if (!canViewCourseIQ && activeTab === 'course') {
      setActiveTab('personal');
    }
  }, [canViewCourseIQ, activeTab]);

  const canEditCurrentTab = activeTab !== 'course' || !isCourseIQReadOnly;
  const canDeleteCurrentTab = activeTab !== 'course' || !isCourseIQReadOnly;
  const canDownloadCurrentTab =
    activeTab !== 'course' || !activeSharedMeta || activeSharedMeta.permissions.downloadNotes === true;
  const canCopyIQ = isAdmin;
  const canPasteIQ = isAdmin;

  // Separate sub-section for View IQ
  const [inViewSection, setInViewSection] = useState(false);
  const [allIQData, setAllIQData] = useState<AllIQStores>(EMPTY_ALL_IQ);
  const [loaded, setLoaded] = useState(false);
  const iqData = allIQData[activeTab];

  // Add IQ bottom sheet (~75% screen)
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [subjectDropdownOpen, setSubjectDropdownOpen] = useState(false);
  const subjectDropdownRef = useRef<HTMLDivElement>(null);

  const [activeDetailTab, setActiveDetailTab] = useState<'question' | 'answer'>('question');
  const [questionInput, setQuestionInput] = useState<string>('');
  const [answerInput, setAnswerInput] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // View IQ A4 Page modal
  const [viewSubjectId, setViewSubjectId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);

  // Inline edits inside A4 table
  const [editingQuestion, setEditingQuestion] = useState<{
    id: string;
    question: string;
  } | null>(null);
  const [editingAnswer, setEditingAnswer] = useState<{
    id: string;
    answer: string;
  } | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<IQItem | null>(null);

  useBackHandler(!!confirmDeleteItem, () => setConfirmDeleteItem(null));
  useBackHandler(!!editingQuestion, () => setEditingQuestion(null));
  useBackHandler(!!editingAnswer, () => setEditingAnswer(null));
  useBackHandler(subjectDropdownOpen, () => setSubjectDropdownOpen(false));
  useBackHandler(addSheetOpen && !subjectDropdownOpen, () => setAddSheetOpen(false));
  useBackHandler(
    !!viewSubjectId &&
      !editingQuestion &&
      !editingAnswer &&
      !confirmDeleteItem &&
      !addSheetOpen,
    () => {
      setViewSubjectId(null);
      setSearchQuery('');
    },
  );
  useBackHandler(inViewSection && !viewSubjectId && !addSheetOpen, () => {
    setInViewSection(false);
  });

  // Close custom subject dropdown on outside click
  useEffect(() => {
    if (!subjectDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        subjectDropdownRef.current &&
        !subjectDropdownRef.current.contains(e.target as Node)
      ) {
        setSubjectDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [subjectDropdownOpen]);

  const email = user?.email ?? '';

  // Load & subscribe to Firestore users/{uid}/iqData/{courseId}
  useEffect(() => {
    if (!user?.id || !activeCourseId) {
      setAllIQData(EMPTY_ALL_IQ);
      setLoaded(false);
      return;
    }
    const localCached = loadLocalIQ(email, activeCourseId);
    setAllIQData(localCached);

    const ref = doc(db, 'users', user.id, 'iqData', activeCourseId);
    const unsub = onSnapshot(
      ref,
      snap => {
        if (snap.exists()) {
          const d = snap.data() as {
            courseItems?: IQStore;
            personalItems?: IQStore;
            extraItems?: IQStore;
          };
          const nextAll: AllIQStores = {
            course: d.courseItems && typeof d.courseItems === 'object' ? d.courseItems : {},
            personal: d.personalItems && typeof d.personalItems === 'object' ? d.personalItems : {},
            extra: d.extraItems && typeof d.extraItems === 'object' ? d.extraItems : {},
          };
          setAllIQData(nextAll);
          saveLocalIQ(email, activeCourseId, nextAll);
        }
        setLoaded(true);
      },
      () => {
        setLoaded(true);
      },
    );
    return unsub;
  }, [user?.id, activeCourseId, email]);

  // Listen for instant Course IQ live-sync from AdminContext
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ shareId: string; courseItems: IQStore }>).detail;
      if (!detail || detail.shareId !== activeCourseId) return;
      setAllIQData(prev => {
        const next: AllIQStores = { ...prev, course: detail.courseItems || {} };
        saveLocalIQ(email, activeCourseId, next);
        return next;
      });
    };
    window.addEventListener('iq-livesync', handler);
    return () => window.removeEventListener('iq-livesync', handler);
  }, [activeCourseId, email]);

  const persistIQ = async (nextTabStore: IQStore, tab: ActiveIQTab = activeTab) => {
    const nextAll: AllIQStores = { ...allIQData, [tab]: nextTabStore };
    setAllIQData(nextAll);
    if (!user?.id || !activeCourseId) return;
    saveLocalIQ(email, activeCourseId, nextAll);
    const fieldName =
      tab === 'course' ? 'courseItems' : tab === 'personal' ? 'personalItems' : 'extraItems';
    const ref = doc(db, 'users', user.id, 'iqData', activeCourseId);
    await setDoc(
      ref,
      { [fieldName]: nextTabStore, updatedAt: Date.now() },
      { mergeFields: [fieldName, 'updatedAt'] },
    );

    // If Admin edited Course IQ on their own course, live-sync to accepted recipients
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
            const filteredCourseItems: IQStore = {};
            for (const [subjId, items] of Object.entries(nextTabStore)) {
              if (!sharedSubjectIds || sharedSubjectIds.includes(subjId)) {
                filteredCourseItems[subjId] = items;
              }
            }
            const syncPayloadsCol = collection(db, 'shareRequests', shareDoc.id, 'syncPayloads');
            await setDocQuietly(doc(syncPayloadsCol, 'iq'), {
              iqJson: JSON.stringify(filteredCourseItems),
              syncedAt,
            });
            await updateDocQuietly(doc(db, 'shareRequests', shareDoc.id), {
              'courseSnapshot.iqJson': '',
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
          ? 'কোর্স IQ শুধুমাত্র দেখা যাবে। নিজের প্রশ্ন-উত্তর যোগ করতে Personal বা Extra ট্যাব ব্যবহার করুন।'
          : 'Course IQ is read-only. Use Personal or Extra tab to add your own entries.',
      );
      return;
    }
    setSelectedSubjectId(preselectSubjectId ?? viewSubjectId ?? '');
    setSubjectDropdownOpen(false);
    setActiveDetailTab('question');
    setQuestionInput('');
    setAnswerInput('');
    setAddSheetOpen(true);
  };

  const handleSaveNewItem = async () => {
    if (!canEditCurrentTab) return;
    const subjId = selectedSubjectId;
    const cleanQuestion = questionInput.trim();
    const cleanAnswer = answerInput.trim();

    if (!subjId) {
      toast.error(isBn ? 'অনুগ্রহ করে একটি সাবজেক্ট সিলেক্ট করুন' : 'Please select a subject');
      return;
    }
    if (!cleanQuestion) {
      setActiveDetailTab('question');
      toast.error(isBn ? 'অনুগ্রহ করে প্রশ্ন (Question) লিখুন' : 'Please enter the Question');
      return;
    }
    if (!cleanAnswer) {
      setActiveDetailTab('answer');
      toast.error(isBn ? 'অনুগ্রহ করে উত্তর (Answer) লিখুন' : 'Please enter the Answer');
      return;
    }

    setSaving(true);
    try {
      const existingList = iqData[subjId] ?? [];
      const newItem: IQItem = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        question: cleanQuestion,
        answer: cleanAnswer,
        createdAt: Date.now(),
      };
      const next: IQStore = {
        ...iqData,
        [subjId]: [...existingList, newItem],
      };
      await persistIQ(next);
      setAddSheetOpen(false);
      setQuestionInput('');
      setAnswerInput('');
      toast.success(isBn ? 'IQ-তে সফলভাবে সেভ হয়েছে' : 'Saved to IQ successfully');
    } catch {
      toast.error(isBn ? 'সেভ করতে সমস্যা হয়েছে' : 'Failed to save entry');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditedQuestion = async () => {
    if (!viewSubjectId || !editingQuestion || !canEditCurrentTab) return;
    const cleanQuestion = editingQuestion.question.trim();
    if (!cleanQuestion) {
      toast.error(isBn ? 'প্রশ্ন খালি রাখা যাবে না' : 'Question cannot be empty');
      return;
    }
    const list = iqData[viewSubjectId] ?? [];
    const updated = list.map(item =>
      item.id === editingQuestion.id ? { ...item, question: cleanQuestion } : item,
    );
    await persistIQ({ ...iqData, [viewSubjectId]: updated });
    setEditingQuestion(null);
    toast.success(isBn ? 'প্রশ্ন আপডেট হয়েছে' : 'Question updated');
  };

  const handleSaveEditedAnswer = async () => {
    if (!viewSubjectId || !editingAnswer || !canEditCurrentTab) return;
    const cleanAnswer = editingAnswer.answer.trim();
    if (!cleanAnswer) {
      toast.error(isBn ? 'উত্তর খালি রাখা যাবে না' : 'Answer cannot be empty');
      return;
    }
    const list = iqData[viewSubjectId] ?? [];
    const updated = list.map(item =>
      item.id === editingAnswer.id ? { ...item, answer: cleanAnswer } : item,
    );
    await persistIQ({ ...iqData, [viewSubjectId]: updated });
    setEditingAnswer(null);
    toast.success(isBn ? 'উত্তর আপডেট হয়েছে' : 'Answer updated');
  };

  const handleDeleteItem = async (id: string) => {
    if (!viewSubjectId || !canDeleteCurrentTab) return;
    const remaining = (iqData[viewSubjectId] ?? []).filter(item => item.id !== id);
    const next: IQStore = { ...iqData };
    if (remaining.length === 0) {
      delete next[viewSubjectId];
    } else {
      next[viewSubjectId] = remaining;
    }
    await persistIQ(next);
    toast.success(isBn ? 'মুছে ফেলা হয়েছে' : 'Entry deleted');
  };

  const viewedSubject = useMemo(
    () => subjects.find(s => s.id === viewSubjectId) ?? null,
    [subjects, viewSubjectId],
  );

  const selectedSubjectObj = useMemo(
    () => subjects.find(s => s.id === selectedSubjectId) ?? null,
    [subjects, selectedSubjectId],
  );

  const filteredItems = useMemo(() => {
    if (!viewSubjectId) return [];
    const list = iqData[viewSubjectId] ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      item =>
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q),
    );
  }, [viewSubjectId, iqData, searchQuery]);

  const IQ_CLIPBOARD_KEY = '@study_iq_clipboard_v1';

  const handleCopyAll = async () => {
    if (!canCopyIQ || !viewedSubject) return;
    const lines: string[] = [`${viewedSubject.title} — IQ`, ''];
    filteredItems.forEach((item, idx) => {
      lines.push(`Q ${idx + 1}. ${item.question}`);
      lines.push(`Answer : ${item.answer}`);
      lines.push('');
    });
    const payload = {
      sourceTitle: viewedSubject.title,
      copiedAt: Date.now(),
      items: filteredItems.map(item => ({
        question: item.question,
        answer: item.answer,
      })),
    };
    try {
      localStorage.setItem(IQ_CLIPBOARD_KEY, JSON.stringify(payload));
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

  const handlePasteIQ = async () => {
    if (!canPasteIQ) return;

    let pastedItems: Array<{
      question: string;
      answer: string;
    }> | null = null;

    try {
      const rawLocal = localStorage.getItem(IQ_CLIPBOARD_KEY);
      if (rawLocal) {
        const parsed = JSON.parse(rawLocal) as {
          items?: Array<{
            question: string;
            answer: string;
          }>;
        };
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          pastedItems = parsed.items;
        }
      }
    } catch { /* ignore */ }

    if (pastedItems && pastedItems.length > 0) {
      if (pastedItems.length === 1) {
        const first = pastedItems[0];
        setQuestionInput(first.question || '');
        setAnswerInput(first.answer || '');
        toast.success(isBn ? 'পেস্ট করা হয়েছে' : 'Pasted');
        return;
      }

      if (!selectedSubjectId) {
        toast.error(
          isBn
            ? 'পেস্ট করার আগে একটি সাবজেক্ট সিলেক্ট করুন'
            : 'Please select a subject before pasting',
        );
        return;
      }

      setSaving(true);
      try {
        const existingList = iqData[selectedSubjectId] ?? [];
        const existingKeys = new Set(
          existingList.map(i => `${i.question.trim()}::${i.answer.trim()}`),
        );
        const newItems: IQItem[] = [];
        pastedItems.forEach((it, idx) => {
          const cleanQuestion = (it.question || '').trim();
          const cleanAnswer = (it.answer || '').trim();
          const key = `${cleanQuestion}::${cleanAnswer}`;
          if (!cleanQuestion || !cleanAnswer || existingKeys.has(key)) return;
          existingKeys.add(key);
          newItems.push({
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${idx}`,
            question: cleanQuestion,
            answer: cleanAnswer,
            createdAt: Date.now() + idx,
          });
        });
        if (newItems.length === 0) {
          toast.info(
            isBn ? 'এই প্রশ্নগুলো আগে থেকেই আছে' : 'All copied entries already exist in this subject',
          );
          return;
        }
        await persistIQ({
          ...iqData,
          [selectedSubjectId]: [...existingList, ...newItems],
        });
        setAddSheetOpen(false);
        toast.success(
          isBn
            ? `${newItems.length}টি প্রশ্ন-উত্তর পেস্ট ও সেভ হয়েছে`
            : `Pasted & saved ${newItems.length} entries`,
        );
      } catch {
        toast.error(isBn ? 'পেস্ট করতে সমস্যা হয়েছে' : 'Failed to paste entries');
      } finally {
        setSaving(false);
      }
      return;
    }

    toast.error(isBn ? 'পেস্ট করার মতো কিছু কপি করা নেই' : 'Nothing copied to paste');
  };

  const handleDownloadPdf = () => {
    if (!canDownloadCurrentTab || !viewedSubject) return;
    const safeTitle = escapeHtml(`${viewedSubject.title} — IQ`);
    const now = new Date();
    const safeDate =
      now.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
      ', ' +
      now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

    const safeWebsite = escapeHtml(appContact.website || '');
    const websiteSpan = safeWebsite
      ? `<span>🌐 Website : <a href="${safeWebsite}">${safeWebsite}</a></span>`
      : '';
    const isOfficial = isAdmin || !!activeSharedMeta;
    const createdBySpan = isOfficial
      ? `<span>📝 Created by : Learning Sathi team</span>`
      : `<span>📝 Created by : ${escapeHtml(email || 'Learning Sathi team')}</span>`;
    const printedBySpan =
      isOfficial && email ? `<span>🖨️ Printed by : ${escapeHtml(email)}</span>` : '';
    const whatsAppSpan =
      isOfficial && appContact.whatsapp
        ? `<span>💬 WhatsApp : ${escapeHtml(appContact.whatsapp)}</span>`
        : '';
    const footerInner = `${createdBySpan}${whatsAppSpan}${websiteSpan}${printedBySpan}`;

    const rowsHtml = filteredItems
      .map(
        (item, idx) => `<tr>
          <td class="q-cell"><span class="q-num">Q ${idx + 1}.</span> ${escapeHtml(item.question).replace(/\n/g, '<br/>')}</td>
          <td class="a-cell"><span class="a-prefix">Answer :</span> ${escapeHtml(item.answer).replace(/\n/g, '<br/>')}</td>
        </tr>`,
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
  table.iq-table { width:100%; border-collapse:collapse; border:1.5px solid #cbd5e1; }
  table.iq-table th { background:#eef2ff; color:#1e1b4b; font-size:13px; font-weight:700; text-align:left; padding:10px 14px; border:1px solid #cbd5e1; }
  table.iq-table td { vertical-align:top; padding:11px 14px; border:1px solid #cbd5e1; font-size:13px; line-height:1.6; width:50%; word-break:break-word; }
  td.q-cell { font-weight:600; color:#1e293b; background:#f8fafc; }
  td.a-cell { color:#1e293b; }
  .q-num { font-weight:700; color:#4f46e5; margin-right:4px; }
  .a-prefix { font-weight:700; color:#047857; margin-right:4px; }
</style></head>
<body>
<table class="pdf-layout">
  <thead><tr><td class="pdf-header-cell"><div class="pdf-header-inner"><span>${safeDate}</span><strong>${safeTitle}</strong></div></td></tr></thead>
  <tfoot><tr><td class="pdf-footer-cell"><div class="pdf-footer-inner">${footerInner}</div></td></tr></tfoot>
  <tbody><tr><td class="pdf-content-cell">
    <h1>${safeTitle}</h1>
    ${
      rowsHtml
        ? `<table class="iq-table"><thead><tr><th>Question</th><th>Answer</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        : '<p style="color:#6b7280">No questions recorded yet.</p>'
    }
  </td></tr></tbody>
</table>
</body></html>`;

    exportHtmlToPdf(html, `${viewedSubject.title} IQ`);
  };

  const totalItemsCount = useMemo(
    () => Object.values(iqData).reduce((acc, list) => acc + list.length, 0),
    [iqData],
  );

  return (
    <Layout>
      <div className="pb-6">
        {/* Opaque Gradient Header + Tabs matching Events & LitHub style */}
        <div
          className="sticky top-0 z-20 relative overflow-hidden rounded-b-2xl shadow-lg"
          style={{
            background:
              'linear-gradient(135deg, hsl(243 88% 52%) 0%, hsl(283 80% 52%) 50%, hsl(313 80% 52%) 100%)',
          }}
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
                  <Brain size={22} className="text-white" strokeWidth={2.2} />
                </div>
              )}
              <div className="min-w-0">
                <h1
                  className="text-2xl font-bold text-white leading-tight truncate"
                  style={{ textShadow: '0 1px 8px rgba(0,0,0,0.25)' }}
                >
                  {inViewSection ? 'View IQ' : 'IQ'}
                </h1>
                <p className="text-xs text-white/85 truncate">
                  {inViewSection
                    ? isBn
                      ? 'যেকোনো সাবজেক্টে ক্লিক করে Important Questions দেখুন'
                      : 'Select a subject to open its A4 IQ sheet'
                    : isBn
                      ? 'গুরুত্বপূর্ণ প্রশ্ন ও উত্তর সংরক্ষণ (Important Questions)'
                      : 'Subject-wise important questions & answers'}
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

          {/* Section Tabs inside gradient header: Personal IQ, Course IQ, Extra IQ */}
          <div className="relative px-2.5 sm:px-3 pb-3 flex gap-1">
            <button
              type="button"
              onClick={() => {
                setActiveTab('personal');
                setEditingQuestion(null);
                setEditingAnswer(null);
              }}
              className={cn(
                'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                activeTab === 'personal'
                  ? 'bg-white text-purple-700 shadow-md'
                  : 'bg-white/15 text-white/85 hover:bg-white/25',
              )}
            >
              <UserIcon size={10} className="shrink-0" />
              <span className="whitespace-nowrap">Personal IQ</span>
            </button>
            {canViewCourseIQ && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('course');
                  setEditingQuestion(null);
                  setEditingAnswer(null);
                }}
                className={cn(
                  'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                  activeTab === 'course'
                    ? 'bg-white text-purple-700 shadow-md'
                    : 'bg-white/15 text-white/85 hover:bg-white/25',
                )}
              >
                <BookOpen size={10} className="shrink-0" />
                <span className="whitespace-nowrap">Course IQ</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveTab('extra');
                setEditingQuestion(null);
                setEditingAnswer(null);
              }}
              className={cn(
                'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                activeTab === 'extra'
                  ? 'bg-white text-purple-700 shadow-md'
                  : 'bg-white/15 text-white/85 hover:bg-white/25',
              )}
            >
              <Sparkles size={10} className="shrink-0" />
              <span className="whitespace-nowrap">Extra IQ</span>
            </button>
          </div>
        </div>

        {/* Main View: either Landing (2 options) OR View IQ (Subject cards) */}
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
                        <h2 className="text-base font-bold text-foreground">View IQ</h2>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {isBn
                            ? `${totalItemsCount}টি প্রশ্ন ও উত্তর`
                            : `${totalItemsCount} ${totalItemsCount === 1 ? 'Question' : 'Questions'}`}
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
                        <h2 className="text-base font-bold text-foreground">Add IQ</h2>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {isBn
                            ? 'সাবজেক্ট সিলেক্ট করে গুরুত্বপূর্ণ প্রশ্ন ও উত্তর যোগ করুন'
                            : 'Add an important question & answer under a subject'}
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
                    const itemCount = (iqData[subj.id] ?? []).length;
                    const accent = CARD_ACCENTS[idx % CARD_ACCENTS.length];

                    return (
                      <ScrollReveal key={subj.id} direction="up" delay={idx * 0.06}>
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.985 }}
                          onClick={() => {
                            setViewSubjectId(subj.id);
                            setSearchQuery('');
                            setEditingQuestion(null);
                            setEditingAnswer(null);
                          }}
                          className={cn(
                            'w-full text-left bg-gradient-to-r border rounded-2xl p-4 shadow-sm hover:shadow-md transition-all flex items-center justify-between gap-3',
                            accent,
                          )}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-xl bg-white/70 dark:bg-white/10 flex items-center justify-center shrink-0">
                              <Brain size={18} className="text-primary" />
                            </div>
                            <div className="min-w-0">
                              <h3 className="font-bold text-foreground text-base truncate">
                                {subj.title}
                              </h3>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {loaded
                                  ? isBn
                                    ? `${itemCount}টি প্রশ্ন`
                                    : `${itemCount} ${itemCount === 1 ? 'question' : 'questions'}`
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

      {/* ── View IQ A4 Page Modal ── */}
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
              className="w-full max-w-4xl h-[92dvh] bg-card border border-border/70 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            >
              {/* Modal Top Toolbar */}
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border/60 bg-secondary/40 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Brain size={18} className="text-primary shrink-0" />
                  <h2 className="font-bold text-sm sm:text-base text-foreground truncate">
                    {viewedSubject.title} — IQ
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
                  {canCopyIQ && (
                    <button
                      type="button"
                      onClick={handleCopyAll}
                      title={isBn ? 'কপি করুন' : 'Copy'}
                      className="p-2 rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {copied ? (
                        <CheckCheck size={16} className="text-emerald-500" />
                      ) : (
                        <Copy size={16} />
                      )}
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
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder={
                      isBn
                        ? 'প্রশ্ন বা উত্তর খুঁজুন...'
                        : 'Search questions or answers...'
                    }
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
                <div className="mx-auto max-w-[820px] min-h-full bg-white text-slate-900 rounded-xl shadow-lg border border-slate-200 p-2.5 sm:p-8">
                  <div className="flex items-center justify-between border-b-2 border-slate-200 pb-3 mb-5">
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                      {viewedSubject.title}
                    </h3>
                    <span className="text-xs font-semibold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-full">
                      A4 IQ Sheet
                    </span>
                  </div>

                  {filteredItems.length === 0 ? (
                    <div className="text-center py-14 text-slate-500">
                      <Brain size={38} className="mx-auto mb-2.5 opacity-40" />
                      <p className="text-sm font-medium">
                        {searchQuery
                          ? isBn
                            ? 'খোঁজার সাথে মিলছে এমন কোনো প্রশ্ন নেই'
                            : 'No matching questions found'
                          : isBn
                            ? 'এই সাবজেক্টে এখনো কোনো প্রশ্ন যোগ করা হয়নি'
                            : 'No IQ entries added for this subject yet'}
                      </p>
                      {canEditCurrentTab && !searchQuery && (
                        <button
                          type="button"
                          onClick={() => openAddSheet(viewedSubject.id)}
                          className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700"
                        >
                          <Plus size={14} />
                          <span>Add IQ</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[540px] sm:min-w-0 border-collapse border border-slate-300 text-sm">
                        <thead>
                          <tr className="bg-indigo-50 text-indigo-950">
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold w-1/2">
                              {isBn ? 'প্রশ্ন (Question)' : 'Question'}
                            </th>
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold w-1/2">
                              {isBn ? 'উত্তর (Answer)' : 'Answer'}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredItems.map((item, idx) => {
                            const isEditingQ = editingQuestion?.id === item.id;
                            const isEditingA = editingAnswer?.id === item.id;

                            return (
                              <tr key={item.id} className="align-top hover:bg-slate-50/70">
                                {/* Column 1: Q {idx + 1}. Question + Inline Edit & Delete */}
                                <td className="border border-slate-300 px-3 py-3 text-slate-900 bg-slate-50/60 w-1/2">
                                  {isEditingQ ? (
                                    <div className="space-y-2">
                                      <textarea
                                        value={editingQuestion.question}
                                        onChange={e =>
                                          setEditingQuestion({
                                            ...editingQuestion,
                                            question: e.target.value,
                                          })
                                        }
                                        rows={3}
                                        autoFocus
                                        className="w-full p-2 rounded-lg border border-indigo-400 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                                      />
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={handleSaveEditedQuestion}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                                        >
                                          <Check size={12} /> {isBn ? 'সেভ' : 'Save'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setEditingQuestion(null)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-300"
                                        >
                                          {isBn ? 'বাতিল' : 'Cancel'}
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="flex items-start justify-between gap-2">
                                      <p className="flex-1 leading-relaxed whitespace-pre-wrap break-words font-semibold text-slate-800">
                                        <span className="font-bold text-indigo-600 mr-1.5 tabular-nums">
                                          Q {idx + 1}.
                                        </span>
                                        {item.question}
                                      </p>
                                      {(canEditCurrentTab || canDeleteCurrentTab) && (
                                        <div className="flex items-center gap-0.5 shrink-0 opacity-80">
                                          {canEditCurrentTab && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setEditingQuestion({
                                                  id: item.id,
                                                  question: item.question,
                                                })
                                              }
                                              title={isBn ? 'প্রশ্ন এডিট' : 'Edit question'}
                                              className="p-1 rounded hover:bg-indigo-100 text-slate-500 hover:text-indigo-700"
                                            >
                                              <Pencil size={12} />
                                            </button>
                                          )}
                                          {canDeleteCurrentTab && (
                                            <button
                                              type="button"
                                              onClick={() => setConfirmDeleteItem(item)}
                                              title={isBn ? 'ডিলিট' : 'Delete'}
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

                                {/* Column 2: Answer : ... + Inline Edit */}
                                <td className="border border-slate-300 px-3 py-3 text-slate-800 w-1/2">
                                  {isEditingA ? (
                                    <div className="space-y-2">
                                      <textarea
                                        value={editingAnswer.answer}
                                        onChange={e =>
                                          setEditingAnswer({
                                            ...editingAnswer,
                                            answer: e.target.value,
                                          })
                                        }
                                        rows={3}
                                        autoFocus
                                        className="w-full p-2 rounded-lg border border-indigo-400 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                                      />
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={handleSaveEditedAnswer}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                                        >
                                          <Check size={12} /> {isBn ? 'সেভ' : 'Save'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setEditingAnswer(null)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-300"
                                        >
                                          {isBn ? 'বাতিল' : 'Cancel'}
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="flex items-start justify-between gap-2">
                                      <p className="flex-1 leading-relaxed whitespace-pre-wrap break-words">
                                        <span className="font-bold text-emerald-700 mr-1.5">
                                          Answer :
                                        </span>
                                        {item.answer}
                                      </p>
                                      {canEditCurrentTab && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setEditingAnswer({
                                              id: item.id,
                                              answer: item.answer,
                                            })
                                          }
                                          title={isBn ? 'উত্তর এডিট' : 'Edit answer'}
                                          className="p-1 rounded hover:bg-indigo-100 text-slate-500 hover:text-indigo-700 shrink-0 opacity-80"
                                        >
                                          <Pencil size={13} />
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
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

      {/* ── Add IQ Bottom Sheet (~75% Screen) ── */}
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
                className="pointer-events-auto h-[75dvh] bg-card border-t-2 border-x-2 border-indigo-500/70 rounded-t-3xl shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="flex items-center justify-between px-5 py-4 border-b border-border/50 shrink-0">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-full bg-primary/10 text-primary">
                      <Brain size={18} />
                    </div>
                    <h2 className="font-bold text-base text-foreground">Add IQ</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    {canPasteIQ && (
                      <button
                        type="button"
                        onClick={handlePasteIQ}
                        disabled={saving}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 text-xs font-semibold transition-colors disabled:opacity-50"
                        title={isBn ? 'কপি করা প্রশ্ন-উত্তর পেস্ট করুন' : 'Paste copied entries'}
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
                  {/* Select Subject Dropdown (Mandatory) */}
                  <div className="relative shrink-0" ref={subjectDropdownRef}>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                      {isBn ? 'সাবজেক্ট সিলেক্ট করুন *' : 'Select Subject *'}
                    </label>
                    <button
                      type="button"
                      onClick={() => setSubjectDropdownOpen(o => !o)}
                      className="w-full h-11 px-3.5 rounded-xl border border-border bg-background text-xs sm:text-sm text-foreground flex items-center justify-between gap-2 focus:outline-none focus:ring-2 focus:ring-primary/40 hover:border-primary/50 transition-colors"
                    >
                      <span
                        className={cn(
                          'truncate',
                          !selectedSubjectObj && 'text-muted-foreground/45',
                        )}
                      >
                        {selectedSubjectObj
                          ? selectedSubjectObj.title
                          : isBn
                            ? 'সাবজেক্ট সিলেক্ট করুন'
                            : 'Select Subject'}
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
                          className="absolute left-0 right-0 mt-1.5 z-30 rounded-xl border border-border bg-card shadow-xl max-h-52 overflow-y-auto py-1"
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

                  {/* Question / Answer Toggle Buttons + Input Box (Both Mandatory) */}
                  <div className="flex-1 flex flex-col min-h-[200px]">
                    <div className="flex items-center gap-2 mb-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setActiveDetailTab('question')}
                        className={cn(
                          'flex-1 flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold border transition-all',
                          activeDetailTab === 'question'
                            ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                            : 'bg-secondary/50 text-muted-foreground border-border hover:text-foreground',
                        )}
                      >
                        <HelpCircle size={14} />
                        <span>{isBn ? 'প্রশ্ন (Question) *' : 'Question *'}</span>
                        {questionInput.trim() && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveDetailTab('answer')}
                        className={cn(
                          'flex-1 flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold border transition-all',
                          activeDetailTab === 'answer'
                            ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                            : 'bg-secondary/50 text-muted-foreground border-border hover:text-foreground',
                        )}
                      >
                        <MessageSquareText size={14} />
                        <span>{isBn ? 'উত্তর (Answer) *' : 'Answer *'}</span>
                        {answerInput.trim() && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                        )}
                      </button>
                    </div>

                    {activeDetailTab === 'question' ? (
                      <div className="flex-1 flex flex-col">
                        <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                          {isBn ? 'গুরুত্বপূর্ণ প্রশ্ন লিখুন *' : 'Write Important Question *'}
                        </label>
                        <textarea
                          value={questionInput}
                          onChange={e => setQuestionInput(e.target.value)}
                          placeholder={
                            isBn
                              ? 'এখানে গুরুত্বপূর্ণ প্রশ্নটি লিখুন...'
                              : 'Write the important question here...'
                          }
                          wrap="soft"
                          className="flex-1 w-full p-3.5 rounded-2xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground/45 leading-relaxed whitespace-pre-wrap break-words focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                        />
                      </div>
                    ) : (
                      <div className="flex-1 flex flex-col">
                        <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                          {isBn ? 'উক্ত প্রশ্নের উত্তর লিখুন *' : 'Write Answer *'}
                        </label>
                        <textarea
                          value={answerInput}
                          onChange={e => setAnswerInput(e.target.value)}
                          placeholder={
                            isBn
                              ? 'এখানে প্রশ্নটির সঠিক উত্তর লিখুন...'
                              : 'Write the answer to this question here...'
                          }
                          wrap="soft"
                          className="flex-1 w-full p-3.5 rounded-2xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground/45 leading-relaxed whitespace-pre-wrap break-words focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                        />
                      </div>
                    )}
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
                    onClick={handleSaveNewItem}
                    disabled={saving}
                    className="flex-1 py-3 rounded-xl bg-primary text-primary-foreground text-sm font-bold shadow-md hover:opacity-90 disabled:opacity-60"
                  >
                    {saving
                      ? isBn
                        ? 'সেভ হচ্ছে...'
                        : 'Saving...'
                      : isBn
                        ? 'সেভ করুন'
                        : 'Save'}
                  </button>
                </div>
              </motion.div>
            </div>
          </>
        )}
      </AnimatePresence>

      {/* Delete Entry Confirmation Modal */}
      <ConfirmModal
        isOpen={!!confirmDeleteItem}
        onClose={() => setConfirmDeleteItem(null)}
        onConfirm={() => {
          if (confirmDeleteItem) {
            void handleDeleteItem(confirmDeleteItem.id);
          }
        }}
        title={isBn ? 'ডিলিট করবেন ?' : 'Delete Question ?'}
        message={
          confirmDeleteItem
            ? isBn
              ? `আপনি কি নিশ্চিত যে "${confirmDeleteItem.question}" মুছে ফেলতে চান?`
              : `Are you sure you want to delete "${confirmDeleteItem.question}"?`
            : ''
        }
        confirmText={isBn ? 'ডিলিট' : 'Delete'}
        cancelText={isBn ? 'বাতিল' : 'Cancel'}
        isDanger
      />
    </Layout>
  );
}

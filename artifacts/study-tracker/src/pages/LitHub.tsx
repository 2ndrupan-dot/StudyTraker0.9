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
  BookMarked,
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
  Feather,
  FileText,
} from 'lucide-react';
import { toast } from 'sonner';

export type LitHubCategory = 'গ্রন্থ' | 'উপন্যাস' | 'ছোটগল্প';

export const LITHUB_CATEGORIES: LitHubCategory[] = ['গ্রন্থ', 'উপন্যাস', 'ছোটগল্প'];

export interface LitHubItem {
  id: string;
  category: LitHubCategory;
  title: string;
  author: string;
  description: string;
  createdAt: number;
}

// subjectId -> LitHubItem[]
export type LitHubStore = Record<string, LitHubItem[]>;
export type ActiveLitHubTab = 'course' | 'personal' | 'extra';
interface AllLitHubStores {
  course: LitHubStore;
  personal: LitHubStore;
  extra: LitHubStore;
}

const EMPTY_ALL_LITHUB: AllLitHubStores = { course: {}, personal: {}, extra: {} };

function localLitHubKey(email: string, courseId: string): string {
  return `@study_lithub_v1_${email}_${courseId}`;
}

function loadLocalLitHub(email: string, courseId: string): AllLitHubStores {
  try {
    const raw = localStorage.getItem(localLitHubKey(email, courseId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AllLitHubStores>;
      return {
        course: parsed.course && typeof parsed.course === 'object' ? parsed.course : {},
        personal: parsed.personal && typeof parsed.personal === 'object' ? parsed.personal : {},
        extra: parsed.extra && typeof parsed.extra === 'object' ? parsed.extra : {},
      };
    }
    return EMPTY_ALL_LITHUB;
  } catch {
    return EMPTY_ALL_LITHUB;
  }
}

function saveLocalLitHub(email: string, courseId: string, data: AllLitHubStores): void {
  try {
    localStorage.setItem(localLitHubKey(email, courseId), JSON.stringify(data));
  } catch { /* ignore quota */ }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatWorkDisplay(title: string, category: LitHubCategory): string {
  return `${title} (${category})`;
}

export function LitHub() {
  const { subjects } = useStudy();
  const { user } = useAuth();
  const { activeCourseId, sharedCoursesMeta } = useCourse();
  const { isAdmin, appContact } = useAdmin();
  const { lang } = useLang();
  const isBn = lang === 'bn';

  const activeSharedMeta = activeCourseId ? sharedCoursesMeta[activeCourseId] : undefined;
  const isSharedCourse = !!activeSharedMeta;
  const canViewCourseLitHub = isAdmin || isSharedCourse;
  const isCourseLitHubReadOnly = isSharedCourse;

  const [activeTab, setActiveTab] = useState<ActiveLitHubTab>('personal');
  useEffect(() => {
    if (!canViewCourseLitHub && activeTab === 'course') {
      setActiveTab('personal');
    }
  }, [canViewCourseLitHub, activeTab]);

  const canEditCurrentTab = activeTab !== 'course' || !isCourseLitHubReadOnly;
  const canDeleteCurrentTab = activeTab !== 'course' || !isCourseLitHubReadOnly;
  const canDownloadCurrentTab =
    activeTab !== 'course' || !activeSharedMeta || activeSharedMeta.permissions.downloadNotes === true;
  const canCopyLitHub = isAdmin;
  const canPasteLitHub = isAdmin;

  // Separate sub-section for View LitHub
  const [inViewSection, setInViewSection] = useState(false);
  const [allLitHubData, setAllLitHubData] = useState<AllLitHubStores>(EMPTY_ALL_LITHUB);
  const [loaded, setLoaded] = useState(false);
  const lithubData = allLitHubData[activeTab];

  // Add LitHub bottom sheet (~75% screen)
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [subjectDropdownOpen, setSubjectDropdownOpen] = useState(false);
  const subjectDropdownRef = useRef<HTMLDivElement>(null);

  const [categoryInput, setCategoryInput] = useState<LitHubCategory | ''>('');
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false);
  const categoryDropdownRef = useRef<HTMLDivElement>(null);

  const [titleInput, setTitleInput] = useState<string>('');
  const [activeDetailTab, setActiveDetailTab] = useState<'author' | 'description'>('author');
  const [authorInput, setAuthorInput] = useState<string>('');
  const [descriptionInput, setDescriptionInput] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // View LitHub A4 Page modal
  const [viewSubjectId, setViewSubjectId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);

  // Inline edits inside A4 table
  const [editingWork, setEditingWork] = useState<{
    id: string;
    title: string;
    category: LitHubCategory;
  } | null>(null);
  const [editingAuthorGroup, setEditingAuthorGroup] = useState<{
    oldAuthor: string;
    newAuthor: string;
  } | null>(null);
  const [editingDescription, setEditingDescription] = useState<{
    id: string;
    description: string;
  } | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<LitHubItem | null>(null);
  const [confirmDeleteDescription, setConfirmDeleteDescription] = useState<LitHubItem | null>(null);

  useBackHandler(!!confirmDeleteItem, () => setConfirmDeleteItem(null));
  useBackHandler(!!confirmDeleteDescription, () => setConfirmDeleteDescription(null));
  useBackHandler(!!editingWork, () => setEditingWork(null));
  useBackHandler(!!editingAuthorGroup, () => setEditingAuthorGroup(null));
  useBackHandler(!!editingDescription, () => setEditingDescription(null));
  useBackHandler(categoryDropdownOpen, () => setCategoryDropdownOpen(false));
  useBackHandler(subjectDropdownOpen, () => setSubjectDropdownOpen(false));
  useBackHandler(addSheetOpen && !subjectDropdownOpen && !categoryDropdownOpen, () =>
    setAddSheetOpen(false),
  );
  useBackHandler(
    !!viewSubjectId &&
      !editingWork &&
      !editingAuthorGroup &&
      !editingDescription &&
      !confirmDeleteItem &&
      !confirmDeleteDescription &&
      !addSheetOpen,
    () => {
      setViewSubjectId(null);
      setSearchQuery('');
    },
  );
  useBackHandler(inViewSection && !viewSubjectId && !addSheetOpen, () => {
    setInViewSection(false);
  });

  // Close custom dropdowns on outside click
  useEffect(() => {
    if (!subjectDropdownOpen && !categoryDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        subjectDropdownOpen &&
        subjectDropdownRef.current &&
        !subjectDropdownRef.current.contains(e.target as Node)
      ) {
        setSubjectDropdownOpen(false);
      }
      if (
        categoryDropdownOpen &&
        categoryDropdownRef.current &&
        !categoryDropdownRef.current.contains(e.target as Node)
      ) {
        setCategoryDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [subjectDropdownOpen, categoryDropdownOpen]);

  const email = user?.email ?? '';

  // Load & subscribe to Firestore users/{uid}/lithubData/{courseId}
  useEffect(() => {
    if (!user?.id || !activeCourseId) {
      setAllLitHubData(EMPTY_ALL_LITHUB);
      setLoaded(false);
      return;
    }
    const localCached = loadLocalLitHub(email, activeCourseId);
    setAllLitHubData(localCached);

    const ref = doc(db, 'users', user.id, 'lithubData', activeCourseId);
    const unsub = onSnapshot(
      ref,
      snap => {
        if (snap.exists()) {
          const d = snap.data() as {
            courseItems?: LitHubStore;
            personalItems?: LitHubStore;
            extraItems?: LitHubStore;
          };
          const nextAll: AllLitHubStores = {
            course: d.courseItems && typeof d.courseItems === 'object' ? d.courseItems : {},
            personal: d.personalItems && typeof d.personalItems === 'object' ? d.personalItems : {},
            extra: d.extraItems && typeof d.extraItems === 'object' ? d.extraItems : {},
          };
          setAllLitHubData(nextAll);
          saveLocalLitHub(email, activeCourseId, nextAll);
        }
        setLoaded(true);
      },
      () => {
        setLoaded(true);
      },
    );
    return unsub;
  }, [user?.id, activeCourseId, email]);

  // Listen for instant Course LitHub live-sync from AdminContext
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ shareId: string; courseItems: LitHubStore }>).detail;
      if (!detail || detail.shareId !== activeCourseId) return;
      setAllLitHubData(prev => {
        const next: AllLitHubStores = { ...prev, course: detail.courseItems || {} };
        saveLocalLitHub(email, activeCourseId, next);
        return next;
      });
    };
    window.addEventListener('lithub-livesync', handler);
    return () => window.removeEventListener('lithub-livesync', handler);
  }, [activeCourseId, email]);

  const persistLitHub = async (nextTabStore: LitHubStore, tab: ActiveLitHubTab = activeTab) => {
    const nextAll: AllLitHubStores = { ...allLitHubData, [tab]: nextTabStore };
    setAllLitHubData(nextAll);
    if (!user?.id || !activeCourseId) return;
    saveLocalLitHub(email, activeCourseId, nextAll);
    const fieldName =
      tab === 'course' ? 'courseItems' : tab === 'personal' ? 'personalItems' : 'extraItems';
    const ref = doc(db, 'users', user.id, 'lithubData', activeCourseId);
    await setDoc(
      ref,
      { [fieldName]: nextTabStore, updatedAt: Date.now() },
      { mergeFields: [fieldName, 'updatedAt'] },
    );

    // If Admin edited Course LitHub on their own course, live-sync to accepted recipients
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
            const filteredCourseItems: LitHubStore = {};
            for (const [subjId, items] of Object.entries(nextTabStore)) {
              if (!sharedSubjectIds || sharedSubjectIds.includes(subjId)) {
                filteredCourseItems[subjId] = items;
              }
            }
            const syncPayloadsCol = collection(db, 'shareRequests', shareDoc.id, 'syncPayloads');
            await setDocQuietly(doc(syncPayloadsCol, 'lithub'), {
              lithubJson: JSON.stringify(filteredCourseItems),
              syncedAt,
            });
            await updateDocQuietly(doc(db, 'shareRequests', shareDoc.id), {
              'courseSnapshot.lithubJson': '',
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
          ? 'কোর্স LitHub শুধুমাত্র দেখা যাবে। নিজের এন্ট্রি যোগ করতে Personal বা Extra ট্যাব ব্যবহার করুন।'
          : 'Course LitHub is read-only. Use Personal or Extra tab to add your own entries.',
      );
      return;
    }
    setSelectedSubjectId(preselectSubjectId ?? viewSubjectId ?? '');
    setSubjectDropdownOpen(false);
    setCategoryDropdownOpen(false);
    setCategoryInput('');
    setTitleInput('');
    setActiveDetailTab('author');
    setAuthorInput('');
    setDescriptionInput('');
    setAddSheetOpen(true);
  };

  const handleSaveNewItem = async () => {
    if (!canEditCurrentTab) return;
    const subjId = selectedSubjectId;
    const cleanTitle = titleInput.trim();
    const cleanAuthor = authorInput.trim();
    const cleanDescription = descriptionInput.trim();

    if (!subjId) {
      toast.error(isBn ? 'অনুগ্রহ করে একটি সাবজেক্ট সিলেক্ট করুন' : 'Please select a subject');
      return;
    }
    if (!categoryInput) {
      toast.error(
        isBn
          ? 'অনুগ্রহ করে ক্যাটাগরি (গ্রন্থ / উপন্যাস / ছোটগল্প) সিলেক্ট করুন'
          : 'Please select a category (গ্রন্থ / উপন্যাস / ছোটগল্প)',
      );
      return;
    }
    if (!cleanTitle) {
      toast.error(
        isBn
          ? `অনুগ্রহ করে ${categoryInput}-এর নাম লিখুন`
          : `Please enter the name of the ${categoryInput}`,
      );
      return;
    }
    if (!cleanAuthor && !cleanDescription) {
      toast.error(
        isBn
          ? 'লেখক অথবা ডেসক্রিপশন — যেকোনো একটি অন্তত লিখুন'
          : 'Please fill at least Author or Description',
      );
      return;
    }

    setSaving(true);
    try {
      const existingList = lithubData[subjId] ?? [];
      const newItem: LitHubItem = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        category: categoryInput,
        title: cleanTitle,
        author: cleanAuthor,
        description: cleanDescription,
        createdAt: Date.now(),
      };
      const next: LitHubStore = {
        ...lithubData,
        [subjId]: [...existingList, newItem],
      };
      await persistLitHub(next);
      setAddSheetOpen(false);
      setCategoryInput('');
      setTitleInput('');
      setAuthorInput('');
      setDescriptionInput('');
      toast.success(isBn ? 'LitHub-এ সফলভাবে সেভ হয়েছে' : 'Saved to LitHub successfully');
    } catch {
      toast.error(isBn ? 'সেভ করতে সমস্যা হয়েছে' : 'Failed to save entry');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditedWork = async () => {
    if (!viewSubjectId || !editingWork || !canEditCurrentTab) return;
    const cleanTitle = editingWork.title.trim();
    if (!cleanTitle) {
      toast.error(isBn ? 'নাম খালি রাখা যাবে না' : 'Title cannot be empty');
      return;
    }
    const list = lithubData[viewSubjectId] ?? [];
    const updated = list.map(item =>
      item.id === editingWork.id
        ? { ...item, title: cleanTitle, category: editingWork.category }
        : item,
    );
    await persistLitHub({ ...lithubData, [viewSubjectId]: updated });
    setEditingWork(null);
    toast.success(isBn ? 'আপডেট হয়েছে' : 'Updated');
  };

  const handleSaveEditedAuthorGroup = async () => {
    if (!viewSubjectId || !editingAuthorGroup || !canEditCurrentTab) return;
    const cleanNewAuthor = editingAuthorGroup.newAuthor.trim();
    const list = lithubData[viewSubjectId] ?? [];
    const oldNorm = editingAuthorGroup.oldAuthor.trim().toLowerCase();
    if (!cleanNewAuthor) {
      const hasEmptyDesc = list.some(
        i => i.author.trim().toLowerCase() === oldNorm && !i.description.trim(),
      );
      if (hasEmptyDesc) {
        toast.error(
          isBn
            ? 'লেখক ও ডেসক্রিপশন দুটোই একসাথে খালি রাখা যাবে না'
            : 'Author and Description cannot both be empty',
        );
        return;
      }
    }
    const updated = list.map(item =>
      item.author.trim().toLowerCase() === oldNorm
        ? { ...item, author: cleanNewAuthor }
        : item,
    );
    await persistLitHub({ ...lithubData, [viewSubjectId]: updated });
    setEditingAuthorGroup(null);
    toast.success(isBn ? 'লেখক আপডেট হয়েছে' : 'Author updated');
  };

  const handleSaveEditedDescription = async () => {
    if (!viewSubjectId || !editingDescription || !canEditCurrentTab) return;
    const cleanDesc = editingDescription.description.trim();
    const list = lithubData[viewSubjectId] ?? [];
    const target = list.find(i => i.id === editingDescription.id);
    if (target && !cleanDesc && !target.author.trim()) {
      toast.error(
        isBn
          ? 'লেখক ও ডেসক্রিপশন দুটোই একসাথে খালি রাখা যাবে না'
          : 'Author and Description cannot both be empty',
      );
      return;
    }
    const updated = list.map(item =>
      item.id === editingDescription.id ? { ...item, description: cleanDesc } : item,
    );
    await persistLitHub({ ...lithubData, [viewSubjectId]: updated });
    setEditingDescription(null);
    toast.success(isBn ? 'ডেসক্রিপশন আপডেট হয়েছে' : 'Description updated');
  };

  const handleDeleteDescription = async (item: LitHubItem) => {
    if (!viewSubjectId || !canDeleteCurrentTab) return;
    if (!item.author.trim()) {
      toast.error(
        isBn
          ? 'লেখক ও ডেসক্রিপশন দুটোই একসাথে খালি রাখা যাবে না'
          : 'Author and Description cannot both be empty',
      );
      return;
    }
    const list = lithubData[viewSubjectId] ?? [];
    const updated = list.map(i => (i.id === item.id ? { ...i, description: '' } : i));
    await persistLitHub({ ...lithubData, [viewSubjectId]: updated });
    toast.success(isBn ? 'ডেসক্রিপশন মুছে ফেলা হয়েছে' : 'Description deleted');
  };

  const handleDeleteItem = async (id: string) => {
    if (!viewSubjectId || !canDeleteCurrentTab) return;
    const remaining = (lithubData[viewSubjectId] ?? []).filter(item => item.id !== id);
    const next: LitHubStore = { ...lithubData };
    if (remaining.length === 0) {
      delete next[viewSubjectId];
    } else {
      next[viewSubjectId] = remaining;
    }
    await persistLitHub(next);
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
    const list = lithubData[viewSubjectId] ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      item =>
        item.title.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.author.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q),
    );
  }, [viewSubjectId, lithubData, searchQuery]);

  const authorGroups = useMemo(() => {
    const map = new Map<string, { author: string; items: LitHubItem[] }>();
    for (const item of filteredItems) {
      const trimmed = item.author.trim();
      const key = trimmed.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(key, { author: trimmed, items: [item] });
      }
    }
    return Array.from(map.values());
  }, [filteredItems]);

  const LITHUB_CLIPBOARD_KEY = '@study_lithub_clipboard_v1';

  const handleCopyAll = async () => {
    if (!canCopyLitHub || !viewedSubject) return;
    const lines: string[] = [`${viewedSubject.title} — LitHub`, ''];
    authorGroups.forEach(group => {
      lines.push(`[${group.author || '-'}]`);
      group.items.forEach((item, idx) => {
        lines.push(`${idx + 1}. ${formatWorkDisplay(item.title, item.category)}`);
        if (item.description) lines.push(`   বিবরণ: ${item.description}`);
      });
      lines.push('');
    });
    const payload = {
      sourceTitle: viewedSubject.title,
      copiedAt: Date.now(),
      items: filteredItems.map(item => ({
        category: item.category,
        title: item.title,
        author: item.author,
        description: item.description,
      })),
    };
    try {
      localStorage.setItem(LITHUB_CLIPBOARD_KEY, JSON.stringify(payload));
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

  const handlePasteLitHub = async () => {
    if (!canPasteLitHub) return;

    let pastedItems: Array<{
      category: LitHubCategory;
      title: string;
      author: string;
      description: string;
    }> | null = null;

    try {
      const rawLocal = localStorage.getItem(LITHUB_CLIPBOARD_KEY);
      if (rawLocal) {
        const parsed = JSON.parse(rawLocal) as {
          items?: Array<{
            category: LitHubCategory;
            title: string;
            author: string;
            description: string;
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
        setCategoryInput(first.category);
        setTitleInput(first.title);
        setAuthorInput(first.author || '');
        setDescriptionInput(first.description || '');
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
        const existingList = lithubData[selectedSubjectId] ?? [];
        const existingKeys = new Set(
          existingList.map(i => `${i.title.trim()}::${i.category}`),
        );
        const newItems: LitHubItem[] = [];
        pastedItems.forEach((it, idx) => {
          const cleanTitle = (it.title || '').trim();
          const key = `${cleanTitle}::${it.category}`;
          if (!cleanTitle || existingKeys.has(key)) return;
          existingKeys.add(key);
          newItems.push({
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${idx}`,
            category: LITHUB_CATEGORIES.includes(it.category) ? it.category : 'গ্রন্থ',
            title: cleanTitle,
            author: (it.author || '').trim(),
            description: (it.description || '').trim(),
            createdAt: Date.now() + idx,
          });
        });
        if (newItems.length === 0) {
          toast.info(
            isBn ? 'এই এন্ট্রিগুলো আগে থেকেই আছে' : 'All copied entries already exist in this subject',
          );
          return;
        }
        await persistLitHub({
          ...lithubData,
          [selectedSubjectId]: [...existingList, ...newItems],
        });
        setAddSheetOpen(false);
        toast.success(
          isBn
            ? `${newItems.length}টি এন্ট্রি পেস্ট ও সেভ হয়েছে`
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
    const safeTitle = escapeHtml(`${viewedSubject.title} — LitHub`);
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

    const rowsHtml = authorGroups
      .map(group =>
        group.items
          .map((item, idx) => {
            const authorCell =
              idx === 0
                ? `<td class="author-cell" rowspan="${group.items.length}">${group.author ? escapeHtml(group.author) : '-'}</td>`
                : '';
            return `<tr>
              ${authorCell}
              <td class="work-cell"><span class="ev-num">${idx + 1}.</span> ${escapeHtml(formatWorkDisplay(item.title, item.category))}</td>
              <td class="desc-cell">${item.description ? escapeHtml(item.description).replace(/\n/g, '<br/>') : '-'}</td>
            </tr>`;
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
  table.lithub-table { width:100%; border-collapse:collapse; border:1.5px solid #cbd5e1; }
  table.lithub-table th { background:#eef2ff; color:#1e1b4b; font-size:13px; font-weight:700; text-align:left; padding:10px 14px; border:1px solid #cbd5e1; }
  table.lithub-table td { vertical-align:top; padding:10px 14px; border:1px solid #cbd5e1; font-size:13px; line-height:1.55; }
  td.author-cell { width:150px; font-weight:700; color:#1e293b; background:#f8fafc; }
  td.work-cell { min-width:190px; font-weight:700; color:#312e81; white-space:nowrap; }
  td.desc-cell { word-break:break-word; color:#1e293b; }
  .ev-num { font-weight:700; color:#4f46e5; margin-right:4px; }
</style></head>
<body>
<table class="pdf-layout">
  <thead><tr><td class="pdf-header-cell"><div class="pdf-header-inner"><span>${safeDate}</span><strong>${safeTitle}</strong></div></td></tr></thead>
  <tfoot><tr><td class="pdf-footer-cell"><div class="pdf-footer-inner">${footerInner}</div></td></tr></tfoot>
  <tbody><tr><td class="pdf-content-cell">
    <h1>${safeTitle}</h1>
    ${
      rowsHtml
        ? `<table class="lithub-table"><thead><tr><th>লেখক</th><th>গ্রন্থ / রচনা</th><th>বিবরণ</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        : '<p style="color:#6b7280">No entries recorded yet.</p>'
    }
  </td></tr></tbody>
</table>
</body></html>`;

    exportHtmlToPdf(html, `${viewedSubject.title} LitHub`);
  };

  const totalItemsCount = useMemo(
    () => Object.values(lithubData).reduce((acc, list) => acc + list.length, 0),
    [lithubData],
  );

  return (
    <Layout>
      <div className="pb-6">
        {/* Opaque Gradient Header + Tabs matching Events style */}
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
                  <BookMarked size={22} className="text-white" strokeWidth={2.2} />
                </div>
              )}
              <div className="min-w-0">
                <h1
                  className="text-2xl font-bold text-white leading-tight truncate"
                  style={{ textShadow: '0 1px 8px rgba(0,0,0,0.25)' }}
                >
                  {inViewSection ? 'View LitHub' : 'LitHub'}
                </h1>
                <p className="text-xs text-white/85 truncate">
                  {inViewSection
                    ? isBn
                      ? 'যেকোনো সাবজেক্টে ক্লিক করে LitHub দেখুন'
                      : 'Select a subject to open its A4 LitHub sheet'
                    : isBn
                      ? 'সাবজেক্ট ভিত্তিক গ্রন্থ, উপন্যাস ও ছোটগল্প সংকলন'
                      : 'Subject-wise books, novels & short stories'}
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

          {/* Section Tabs inside gradient header: Personal LitHub, Course LitHub, Extra LitHub */}
          <div className="relative px-2.5 sm:px-3 pb-3 flex gap-1">
            <button
              type="button"
              onClick={() => {
                setActiveTab('personal');
                setEditingWork(null);
                setEditingAuthorGroup(null);
                setEditingDescription(null);
              }}
              className={cn(
                'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                activeTab === 'personal'
                  ? 'bg-white text-purple-700 shadow-md'
                  : 'bg-white/15 text-white/85 hover:bg-white/25',
              )}
            >
              <UserIcon size={10} className="shrink-0" />
              <span className="whitespace-nowrap">Personal LitHub</span>
            </button>
            {canViewCourseLitHub && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('course');
                  setEditingWork(null);
                  setEditingAuthorGroup(null);
                  setEditingDescription(null);
                }}
                className={cn(
                  'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                  activeTab === 'course'
                    ? 'bg-white text-purple-700 shadow-md'
                    : 'bg-white/15 text-white/85 hover:bg-white/25',
                )}
              >
                <BookOpen size={10} className="shrink-0" />
                <span className="whitespace-nowrap">Course LitHub</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveTab('extra');
                setEditingWork(null);
                setEditingAuthorGroup(null);
                setEditingDescription(null);
              }}
              className={cn(
                'flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl text-[10.5px] sm:text-xs font-bold transition-all',
                activeTab === 'extra'
                  ? 'bg-white text-purple-700 shadow-md'
                  : 'bg-white/15 text-white/85 hover:bg-white/25',
              )}
            >
              <Sparkles size={10} className="shrink-0" />
              <span className="whitespace-nowrap">Extra LitHub</span>
            </button>
          </div>
        </div>

        {/* Main View: either Landing (2 options) OR View LitHub (Subject cards) */}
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
                        <h2 className="text-base font-bold text-foreground">View LitHub</h2>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {isBn
                            ? `${totalItemsCount}টি এন্ট্রি`
                            : `${totalItemsCount} ${totalItemsCount === 1 ? 'Item' : 'Items'}`}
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
                        <h2 className="text-base font-bold text-foreground">Add LitHub</h2>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {isBn
                            ? 'সাবজেক্ট, ক্যাটাগরি, লেখক ও বিবরণসহ নতুন রচনা যোগ করুন'
                            : 'Add a book, novel or short story under a subject'}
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
                    const itemCount = (lithubData[subj.id] ?? []).length;
                    const accent = CARD_ACCENTS[idx % CARD_ACCENTS.length];

                    return (
                      <ScrollReveal key={subj.id} direction="up" delay={idx * 0.06}>
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.985 }}
                          onClick={() => {
                            setViewSubjectId(subj.id);
                            setSearchQuery('');
                            setEditingWork(null);
                            setEditingAuthorGroup(null);
                            setEditingDescription(null);
                          }}
                          className={cn(
                            'w-full text-left bg-gradient-to-r border rounded-2xl p-4 shadow-sm hover:shadow-md transition-all flex items-center justify-between gap-3',
                            accent,
                          )}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-xl bg-white/70 dark:bg-white/10 flex items-center justify-center shrink-0">
                              <BookMarked size={18} className="text-primary" />
                            </div>
                            <div className="min-w-0">
                              <h3 className="font-bold text-foreground text-base truncate">
                                {subj.title}
                              </h3>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {loaded
                                  ? isBn
                                    ? `${itemCount}টি রচনা`
                                    : `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`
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

      {/* ── View LitHub A4 Page Modal ── */}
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
                  <BookMarked size={18} className="text-primary shrink-0" />
                  <h2 className="font-bold text-sm sm:text-base text-foreground truncate">
                    {viewedSubject.title} — LitHub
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
                  {canCopyLitHub && (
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
                        ? 'গ্রন্থ, ক্যাটাগরি, লেখক বা বিবরণ খুঁজুন...'
                        : 'Search title, category, author or description...'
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
                      A4 LitHub Sheet
                    </span>
                  </div>

                  {filteredItems.length === 0 ? (
                    <div className="text-center py-14 text-slate-500">
                      <BookMarked size={38} className="mx-auto mb-2.5 opacity-40" />
                      <p className="text-sm font-medium">
                        {searchQuery
                          ? isBn
                            ? 'খোঁজার সাথে মিলছে এমন কোনো এন্ট্রি নেই'
                            : 'No matching entries found'
                          : isBn
                            ? 'এই সাবজেক্টে এখনো কোনো কিছু যোগ করা হয়নি'
                            : 'No LitHub entries added for this subject yet'}
                      </p>
                      {canEditCurrentTab && !searchQuery && (
                        <button
                          type="button"
                          onClick={() => openAddSheet(viewedSubject.id)}
                          className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700"
                        >
                          <Plus size={14} />
                          <span>Add LitHub</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[600px] sm:min-w-0 border-collapse border border-slate-300 text-sm">
                        <thead>
                          <tr className="bg-indigo-50 text-indigo-950">
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold w-36 sm:w-44">
                              {isBn ? 'লেখক' : 'Author'}
                            </th>
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold whitespace-nowrap">
                              {isBn ? 'গ্রন্থ / রচনা' : 'Title (Category)'}
                            </th>
                            <th className="border border-slate-300 px-3 py-2.5 text-left font-bold min-w-[240px] sm:min-w-0">
                              {isBn ? 'ডেসক্রিপশন' : 'Description'}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {authorGroups.map(group =>
                            group.items.map((item, idx) => {
                              const isEditingAuthorThis =
                                editingAuthorGroup?.oldAuthor.trim().toLowerCase() ===
                                group.author.trim().toLowerCase();
                              const isEditingWorkThis = editingWork?.id === item.id;
                              const isEditingDescThis = editingDescription?.id === item.id;

                              return (
                                <tr key={item.id} className="align-top hover:bg-slate-50/70">
                                  {/* Column 1: Author (grouped with rowSpan) + Inline Edit */}
                                  {idx === 0 && (
                                    <td
                                      rowSpan={group.items.length}
                                      className="border border-slate-300 px-3 py-3 font-bold text-slate-800 bg-slate-50/80"
                                    >
                                      {isEditingAuthorThis ? (
                                        <div className="space-y-1.5">
                                          <input
                                            type="text"
                                            value={editingAuthorGroup.newAuthor}
                                            onChange={e =>
                                              setEditingAuthorGroup({
                                                ...editingAuthorGroup,
                                                newAuthor: e.target.value,
                                              })
                                            }
                                            autoFocus
                                            placeholder={isBn ? 'লেখকের নাম...' : 'Author name...'}
                                            className="w-full px-2 py-1 rounded border border-indigo-400 bg-white text-slate-900 text-xs font-normal focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                          />
                                          <div className="flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={handleSaveEditedAuthorGroup}
                                              className="p-1 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                                            >
                                              <Check size={11} />
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setEditingAuthorGroup(null)}
                                              className="p-1 rounded bg-slate-200 text-slate-700 hover:bg-slate-300"
                                            >
                                              <X size={11} />
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <div className="flex items-start justify-between gap-1.5">
                                          <span
                                            className={cn(
                                              'leading-relaxed break-words',
                                              !group.author && 'text-slate-400 font-normal',
                                            )}
                                          >
                                            {group.author || '-'}
                                          </span>
                                          {canEditCurrentTab && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setEditingAuthorGroup({
                                                  oldAuthor: group.author,
                                                  newAuthor: group.author,
                                                })
                                              }
                                              title={isBn ? 'লেখক এডিট' : 'Edit author'}
                                              className="p-1 rounded hover:bg-indigo-100 text-slate-500 hover:text-indigo-700 shrink-0 opacity-80"
                                            >
                                              <Pencil size={12} />
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </td>
                                  )}

                                  {/* Column 2: Title (Category) with per-author serial 1, 2, 3... + Edit/Delete */}
                                  <td className="border border-slate-300 px-3 py-3 font-bold text-indigo-900 whitespace-nowrap">
                                    {isEditingWorkThis ? (
                                      <div className="flex flex-col gap-1.5">
                                        <input
                                          type="text"
                                          value={editingWork.title}
                                          onChange={e =>
                                            setEditingWork({ ...editingWork, title: e.target.value })
                                          }
                                          autoFocus
                                          className="w-full px-2 py-1 rounded border border-indigo-400 bg-white text-indigo-950 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                        />
                                        <div className="flex flex-wrap gap-1">
                                          {LITHUB_CATEGORIES.map(cat => (
                                            <button
                                              key={cat}
                                              type="button"
                                              onClick={() =>
                                                setEditingWork({ ...editingWork, category: cat })
                                              }
                                              className={cn(
                                                'px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors',
                                                editingWork.category === cat
                                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                                  : 'bg-white text-slate-600 border-slate-300',
                                              )}
                                            >
                                              {cat}
                                            </button>
                                          ))}
                                        </div>
                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={handleSaveEditedWork}
                                            title={isBn ? 'সেভ' : 'Save'}
                                            className="p-1 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                                          >
                                            <Check size={11} />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setEditingWork(null)}
                                            title={isBn ? 'বাতিল' : 'Cancel'}
                                            className="p-1 rounded bg-slate-200 text-slate-700 hover:bg-slate-300"
                                          >
                                            <X size={11} />
                                          </button>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 whitespace-nowrap">
                                          <span className="font-bold text-indigo-600 shrink-0 tabular-nums">
                                            {idx + 1}.
                                          </span>
                                          <span className="leading-snug whitespace-nowrap">
                                            {formatWorkDisplay(item.title, item.category)}
                                          </span>
                                        </div>
                                        {(canEditCurrentTab || canDeleteCurrentTab) && (
                                          <div className="flex items-center gap-0.5 shrink-0 opacity-80">
                                            {canEditCurrentTab && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setEditingWork({
                                                    id: item.id,
                                                    title: item.title,
                                                    category: item.category,
                                                  })
                                                }
                                                title={isBn ? 'নাম ও ক্যাটাগরি এডিট' : 'Edit title & category'}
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

                                  {/* Column 3: Description + Inline Edit */}
                                  <td className="border border-slate-300 px-3 py-3 text-slate-800">
                                    {isEditingDescThis ? (
                                      <div className="space-y-2">
                                        <textarea
                                          value={editingDescription.description}
                                          onChange={e =>
                                            setEditingDescription({
                                              ...editingDescription,
                                              description: e.target.value,
                                            })
                                          }
                                          rows={3}
                                          autoFocus
                                          className="w-full p-2 rounded-lg border border-indigo-400 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                                        />
                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={handleSaveEditedDescription}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                                          >
                                            <Check size={12} /> {isBn ? 'সেভ' : 'Save'}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setEditingDescription(null)}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-300"
                                          >
                                            {isBn ? 'বাতিল' : 'Cancel'}
                                          </button>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="flex items-start justify-between gap-2">
                                        <p
                                          className={cn(
                                            'flex-1 leading-relaxed whitespace-pre-wrap break-words',
                                            !item.description && 'text-slate-400',
                                          )}
                                        >
                                          {item.description || '-'}
                                        </p>
                                        {(canEditCurrentTab || (canDeleteCurrentTab && !!item.description.trim())) && (
                                          <div className="flex items-center gap-0.5 shrink-0 opacity-80">
                                            {canEditCurrentTab && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setEditingDescription({
                                                    id: item.id,
                                                    description: item.description,
                                                  })
                                                }
                                                title={isBn ? 'ডেসক্রিপশন এডিট' : 'Edit description'}
                                                className="p-1 rounded hover:bg-indigo-100 text-slate-500 hover:text-indigo-700"
                                              >
                                                <Pencil size={13} />
                                              </button>
                                            )}
                                            {canDeleteCurrentTab && !!item.description.trim() && (
                                              <button
                                                type="button"
                                                onClick={() => setConfirmDeleteDescription(item)}
                                                title={isBn ? 'ডেসক্রিপশন ডিলিট' : 'Delete description'}
                                                className="p-1 rounded hover:bg-red-100 text-slate-500 hover:text-red-600"
                                              >
                                                <Trash2 size={13} />
                                              </button>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    )}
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

      {/* ── Add LitHub Bottom Sheet (~75% Screen) ── */}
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
                      <BookMarked size={18} />
                    </div>
                    <h2 className="font-bold text-base text-foreground">Add LitHub</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    {canPasteLitHub && (
                      <button
                        type="button"
                        onClick={handlePasteLitHub}
                        disabled={saving}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 text-xs font-semibold transition-colors disabled:opacity-50"
                        title={isBn ? 'কপি করা এন্ট্রি পেস্ট করুন' : 'Paste copied entries'}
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
                  {/* Top Row: Select Subject & Categories */}
                  <div className="grid grid-cols-2 gap-3 shrink-0">
                    {/* Subject Dropdown */}
                    <div className="relative" ref={subjectDropdownRef}>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5 truncate">
                        {isBn ? 'সাবজেক্ট' : 'Select Subject'}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setSubjectDropdownOpen(o => !o);
                          setCategoryDropdownOpen(false);
                        }}
                        className="w-full h-11 px-3 rounded-xl border border-border bg-background text-xs sm:text-sm text-foreground flex items-center justify-between gap-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40 hover:border-primary/50 transition-colors"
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

                    {/* Categories Dropdown */}
                    <div className="relative" ref={categoryDropdownRef}>
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5 truncate">
                        {isBn ? 'ক্যাটাগরি' : 'Categories'}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setCategoryDropdownOpen(o => !o);
                          setSubjectDropdownOpen(false);
                        }}
                        className="w-full h-11 px-3 rounded-xl border border-border bg-background text-xs sm:text-sm text-foreground flex items-center justify-between gap-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40 hover:border-primary/50 transition-colors"
                      >
                        <span
                          className={cn('truncate', !categoryInput && 'text-muted-foreground/45')}
                        >
                          {categoryInput || (isBn ? 'সিলেক্ট' : 'Select')}
                        </span>
                        <ChevronDown
                          size={15}
                          className={cn(
                            'text-muted-foreground shrink-0 transition-transform duration-200',
                            categoryDropdownOpen && 'rotate-180 text-primary',
                          )}
                        />
                      </button>

                      <AnimatePresence>
                        {categoryDropdownOpen && (
                          <motion.div
                            initial={{ opacity: 0, y: -4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.15 }}
                            className="absolute left-0 right-0 mt-1.5 z-30 rounded-xl border border-border bg-card shadow-xl py-1"
                          >
                            {LITHUB_CATEGORIES.map(cat => {
                              const isSel = categoryInput === cat;
                              return (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => {
                                    setCategoryInput(cat);
                                    setCategoryDropdownOpen(false);
                                  }}
                                  className={cn(
                                    'w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 transition-colors',
                                    isSel
                                      ? 'bg-primary/10 text-primary font-semibold'
                                      : 'text-foreground hover:bg-secondary/70',
                                  )}
                                >
                                  <span>{cat}</span>
                                  {isSel && <Check size={14} className="shrink-0 text-primary" />}
                                </button>
                              );
                            })}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>

                  {/* Title Box: appears once a Category is selected */}
                  {categoryInput && (
                    <motion.div
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="shrink-0"
                    >
                      <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                        {isBn ? `${categoryInput}-এর নাম` : `Name (${categoryInput})`}
                      </label>
                      <input
                        type="text"
                        value={titleInput}
                        onChange={e => setTitleInput(e.target.value)}
                        placeholder={
                          isBn
                            ? `যেমন: শীতলা মঙ্গল`
                            : `e.g. শীতলা মঙ্গল`
                        }
                        className="w-full h-11 px-3.5 rounded-xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground/45 focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                    </motion.div>
                  )}

                  {/* Author / Description Toggle Options + Input Box */}
                  <div className="flex-1 flex flex-col min-h-[170px]">
                    <div className="flex items-center gap-2 mb-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setActiveDetailTab('author')}
                        className={cn(
                          'flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-all',
                          activeDetailTab === 'author'
                            ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                            : 'bg-secondary/50 text-muted-foreground border-border hover:text-foreground',
                        )}
                      >
                        <Feather size={13} />
                        <span>{isBn ? 'লেখক' : 'লেখক (Author)'}</span>
                        {authorInput.trim() && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveDetailTab('description')}
                        className={cn(
                          'flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-all',
                          activeDetailTab === 'description'
                            ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                            : 'bg-secondary/50 text-muted-foreground border-border hover:text-foreground',
                        )}
                      >
                        <FileText size={13} />
                        <span>{isBn ? 'ডেসক্রিপশন' : 'ডেসক্রিপশন (Description)'}</span>
                        {descriptionInput.trim() && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                        )}
                      </button>
                    </div>

                    {activeDetailTab === 'author' ? (
                      <div className="flex-1 flex flex-col">
                        <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                          {isBn ? 'লেখকের নাম' : 'Author Name'}
                        </label>
                        <textarea
                          value={authorInput}
                          onChange={e => setAuthorInput(e.target.value)}
                          placeholder={
                            isBn
                              ? 'এখানে লেখকের নাম লিখুন...'
                              : 'Write the author name here...'
                          }
                          wrap="soft"
                          className="flex-1 w-full p-3.5 rounded-2xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground/45 leading-relaxed whitespace-pre-wrap break-words focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                        />
                      </div>
                    ) : (
                      <div className="flex-1 flex flex-col">
                        <label className="block text-xs font-semibold text-muted-foreground mb-1.5">
                          {isBn ? 'গ্রন্থ সম্পর্কে বিবরণ' : 'Description'}
                        </label>
                        <textarea
                          value={descriptionInput}
                          onChange={e => setDescriptionInput(e.target.value)}
                          placeholder={
                            isBn
                              ? 'উক্ত গ্রন্থ/উপন্যাস/ছোটগল্প সম্পর্কে যাবতীয় বিবরণ এখানে লিখুন...'
                              : 'Write full description about this work here...'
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

      {/* Delete Description Confirmation Modal */}
      <ConfirmModal
        isOpen={!!confirmDeleteDescription}
        onClose={() => setConfirmDeleteDescription(null)}
        onConfirm={() => {
          if (confirmDeleteDescription) {
            void handleDeleteDescription(confirmDeleteDescription);
          }
        }}
        title={isBn ? 'ডেসক্রিপশন ডিলিট করবেন ?' : 'Delete Description ?'}
        message={
          confirmDeleteDescription
            ? isBn
              ? `আপনি কি নিশ্চিত যে "${formatWorkDisplay(confirmDeleteDescription.title, confirmDeleteDescription.category)}"-এর ডেসক্রিপশন মুছে ফেলতে চান?`
              : `Are you sure you want to delete the description for "${formatWorkDisplay(confirmDeleteDescription.title, confirmDeleteDescription.category)}"?`
            : ''
        }
        confirmText={isBn ? 'ডিলিট' : 'Delete'}
        cancelText={isBn ? 'বাতিল' : 'Cancel'}
        isDanger
      />

      {/* Delete Entry Confirmation Modal */}
      <ConfirmModal
        isOpen={!!confirmDeleteItem}
        onClose={() => setConfirmDeleteItem(null)}
        onConfirm={() => {
          if (confirmDeleteItem) {
            void handleDeleteItem(confirmDeleteItem.id);
          }
        }}
        title={isBn ? 'ডিলিট করবেন ?' : 'Delete Entry ?'}
        message={
          confirmDeleteItem
            ? isBn
              ? `আপনি কি নিশ্চিত যে "${formatWorkDisplay(confirmDeleteItem.title, confirmDeleteItem.category)}" মুছে ফেলতে চান?`
              : `Are you sure you want to delete "${formatWorkDisplay(confirmDeleteItem.title, confirmDeleteItem.category)}"?`
            : ''
        }
        confirmText={isBn ? 'ডিলিট' : 'Delete'}
        cancelText={isBn ? 'বাতিল' : 'Cancel'}
        isDanger
      />
    </Layout>
  );
}

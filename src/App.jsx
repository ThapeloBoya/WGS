import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Leaf,
  X,
  Plus,
  Pencil,
  UserX,
  UserCheck,
  AlertCircle,
  CalendarDays,
  Users,
  CheckCircle2,
  XCircle,
  ChevronDown,
  Search,
  RotateCcw,
} from 'lucide-react';
import { isSupabaseConfigured } from './lib/supabase';
import { getPreviousMonthYear, formatMonthYear, monthKey, parseMonthKey, buildMonthOptions } from './lib/date';
import { getBookCode, saveBookCode, clearBookCode } from './lib/bookCode';
import {
  fetchCustomers,
  fetchMonthPayments,
  ensureMonthRecords,
  checkBookCode,
  togglePayment,
  addCustomer,
  renameCustomer,
  setCustomerActive,
  addCustomerToMonth,
  fetchMonthBalance,
  saveMonthlyAccountBalance,
  isInvalidCodeError,
} from './services/paymentBookService';

function formatSavedTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatZAR(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 'R 0.00';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const [whole, cents] = abs.toFixed(2).split('.');
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}R ${withCommas}.${cents}`;
}

function parseBalanceInput(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[Rr\s,]/g, '')
    .trim();
  if (!cleaned) return { error: 'Enter an amount.' };
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) {
    return { error: 'Enter a valid amount (numbers only, up to 2 decimals).' };
  }
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return { error: 'Enter a valid amount.' };
  if (value < 0) return { error: 'Amount cannot be negative.' };
  if (value > 999999999.99) return { error: 'Amount is too large.' };
  return { value: Math.round(value * 100) / 100 };
}

function MessageBox({ tone = 'error', children }) {
  const tones = {
    error: 'border-red-200 bg-red-50/80 text-red-800',
    warn: 'border-amber-200 bg-amber-50/80 text-amber-900',
    info: 'border-sky-200 bg-sky-50/80 text-sky-900',
    success: 'border-emerald-200 bg-emerald-50/80 text-emerald-900',
  };
  return (
    <div className={`rounded-xl border px-4 py-3 text-sm ${tones[tone] || tones.error}`}>
      <div className="flex gap-3">
        <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
        <div>{children}</div>
      </div>
    </div>
  );
}

const SELECTED_MONTH_STORAGE_KEY = 'garden_payment_book_selected_month';

function getInitialSelectedMonth() {
  try {
    const saved = localStorage.getItem(SELECTED_MONTH_STORAGE_KEY);
    if (saved) {
      const parsed = parseMonthKey(saved);
      if (
        parsed &&
        Number.isInteger(parsed.month) &&
        Number.isInteger(parsed.year) &&
        parsed.month >= 1 &&
        parsed.month <= 12 &&
        parsed.year >= 2000 &&
        parsed.year <= 2100
      ) {
        return parsed;
      }
    }
  } catch {
    // ignore storage errors
  }
  // Default to the previous calendar month (the payment period being tracked).
  return getPreviousMonthYear();
}

export default function App() {
  const [selected, setSelected] = useState(getInitialSelectedMonth);
  const [rows, setRows] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [savingIds, setSavingIds] = useState({});
  const [rowError, setRowError] = useState('');

  // Book code modal
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [codeError, setCodeError] = useState('');
  const [codeChecking, setCodeChecking] = useState(false);
  const [pendingAction, setPendingAction] = useState(null); // function to retry
  const [codePromptMessage, setCodePromptMessage] = useState('');

  // Manage customers modal
  const [manageOpen, setManageOpen] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerBusy, setCustomerBusy] = useState(false);
  const [customerError, setCustomerError] = useState('');
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [editingName, setEditingName] = useState('');

  // Month picker popover
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const monthPickerRef = useRef(null);

  // Search / filter
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // all | paid | unpaid

  // Undo
  const [undo, setUndo] = useState(null); // { id, rowId, customerName, previousIsPaid, newIsPaid }
  const [undoBusy, setUndoBusy] = useState(false);
  const undoTimerRef = useRef(null);
  const undoIdRef = useRef(0);
  const undoRef = useRef(null);
  const rowsRef = useRef([]);

  // Monthly money balances (manual, per month; independently editable)
  const [balance, setBalance] = useState(null); // { month, year, amount, savingsAmount, updatedAt } | null
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceError, setBalanceError] = useState('');
  const [balanceTab, setBalanceTab] = useState('main'); // main | savings
  const [balanceModalOpen, setBalanceModalOpen] = useState(false);
  const [balanceInput, setBalanceInput] = useState('');
  const [balanceSaving, setBalanceSaving] = useState(false);
  const [balanceModalError, setBalanceModalError] = useState('');
  const [balanceMessage, setBalanceMessage] = useState('');

  const monthOptions = useMemo(() => buildMonthOptions({ startYear: 2024, startMonth: 1, monthsAhead: 6 }), []);
  const monthRequestRef = useRef('');

  const clearUndoTimer = () => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  };

  const showUndo = (nextUndo) => {
    clearUndoTimer();
    setUndo(nextUndo);
    undoTimerRef.current = setTimeout(() => {
      setUndo((current) => (current?.id === nextUndo.id ? null : current));
      undoTimerRef.current = null;
    }, 5000);
  };

  useEffect(() => {
    undoRef.current = undo;
  }, [undo]);

  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  useEffect(() => {
    return () => {
      clearUndoTimer();
    };
  }, []);

  useEffect(() => {
    function handleOutside(e) {
      if (monthPickerRef.current && !monthPickerRef.current.contains(e.target)) {
        setMonthPickerOpen(false);
      }
    }
    function handleKey(e) {
      if (e.key === 'Escape') setMonthPickerOpen(false);
    }
    if (monthPickerOpen) {
      document.addEventListener('mousedown', handleOutside);
      document.addEventListener('keydown', handleKey);
    }
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [monthPickerOpen]);

  const loadMonth = async (month, year) => {
    const requestKey = `${year}-${month}`;
    monthRequestRef.current = requestKey;
    if (!isSupabaseConfigured) {
      setLoading(false);
      setBalanceLoading(false);
      setRows([]);
      setBalance(null);
      return;
    }
    setLoading(true);
    setLoadError('');
    setRowError('');
    setBalanceLoading(true);
    setBalanceError('');
    setBalanceMessage('');
    setBalance(null);
    try {
      await ensureMonthRecords(month, year);
      const [data, balanceData] = await Promise.all([
        fetchMonthPayments(month, year),
        fetchMonthBalance(month, year).catch((err) => {
          console.error('Error loading balance:', err);
          return { __error: err?.message || true };
        }),
      ]);
      if (monthRequestRef.current !== requestKey) return;
      setRows(data);
      if (balanceData && balanceData.__error) {
        setBalanceError('Could not load the account balance for this month.');
        setBalance(null);
      } else {
        setBalance(balanceData);
      }
    } catch (err) {
      console.error('Load month failed:', err);
      try {
        const [data, balanceData] = await Promise.all([
          fetchMonthPayments(month, year),
          fetchMonthBalance(month, year).catch(() => null),
        ]);
        if (monthRequestRef.current !== requestKey) return;
        setRows(data);
        setBalance(balanceData && !balanceData.__error ? balanceData : null);
        if (data.length === 0) {
          setLoadError('Could not set up this month. Please check your connection and try again.');
        }
      } catch (innerErr) {
        if (monthRequestRef.current !== requestKey) return;
        setLoadError(innerErr?.message || err?.message || 'Could not load this month.');
        setRows([]);
        setBalance(null);
      }
    } finally {
      if (monthRequestRef.current === requestKey) {
        setLoading(false);
        setBalanceLoading(false);
      }
    }
  };

  const loadCustomers = async () => {
    if (!isSupabaseConfigured) return;
    try {
      const data = await fetchCustomers();
      setCustomers(data);
    } catch (err) {
      console.error('Load customers failed:', err);
    }
  };

  useEffect(() => {
    loadMonth(selected.month, selected.year);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.month, selected.year]);

  useEffect(() => {
    loadCustomers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getActiveBalanceValue = (tab = balanceTab) => {
    if (!balance) return null;
    return tab === 'savings' ? balance.savingsAmount : balance.amount;
  };

  const balanceTabLabel = (tab) => (tab === 'savings' ? 'Savings pocket' : 'Main account');

  const openBalanceModal = () => {
    const current = getActiveBalanceValue(balanceTab);
    setBalanceMessage('');
    setBalanceError('');
    setBalanceModalError('');
    setBalanceInput(current === null || current === undefined ? '' : String(current));
    setBalanceModalOpen(true);
  };

  const closeBalanceModal = () => {
    if (balanceSaving) return;
    setBalanceModalOpen(false);
    setBalanceModalError('');
  };

  const submitBalanceSave = async (amountValue, month, year, balanceType) => {
    setBalanceSaving(true);
    setBalanceModalError('');
    setBalanceMessage('');
    try {
      const saved = await saveMonthlyAccountBalance(month, year, balanceType, amountValue);
      if (monthRequestRef.current === `${year}-${month}`) {
        setBalance(saved);
        setBalanceMessage(`${balanceTabLabel(balanceType)} balance saved.`);
      }
      setBalanceModalOpen(false);
    } catch (err) {
      console.error('Save balance failed:', err);
      if (isInvalidCodeError(err)) {
        clearBookCode();
        setBalanceModalOpen(false);
        askForCode('Enter the book code to save this balance.', () => {
          // Re-open with the same amount and retry after code is verified.
          setBalanceInput(String(amountValue));
          setBalanceModalOpen(true);
          setTimeout(() => {
            submitBalanceSave(amountValue, month, year, balanceType);
          }, 0);
        });
        return;
      }
      const msg = err?.message || 'Could not save the balance. Please check your connection and try again.';
      setBalanceModalError(`Could not save the balance. ${msg}`);
    } finally {
      setBalanceSaving(false);
    }
  };

  const handleSaveBalance = async () => {
    const parsed = parseBalanceInput(balanceInput);
    if (parsed.error) {
      setBalanceModalError(parsed.error);
      return;
    }
    await submitBalanceSave(parsed.value, selected.month, selected.year, balanceTab);
  };

  const stats = useMemo(() => {
    const activeRows = rows.filter((r) => r.customerIsActive);
    const total = activeRows.length;
    const paid = activeRows.filter((r) => r.isPaid).length;
    const notPaid = total - paid;
    return { total, paid, notPaid };
  }, [rows]);

  const visibleRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const filtered = rows.filter((row) => {
      if (q && !row.customerName.toLowerCase().includes(q)) return false;
      if (statusFilter === 'paid' && !row.isPaid) return false;
      if (statusFilter === 'unpaid' && row.isPaid) return false;
      return true;
    });

    filtered.sort((a, b) => {
      // 1) Unpaid first, 2) paid underneath
      if (a.isPaid !== b.isPaid) return a.isPaid ? 1 : -1;
      // 3) Alphabetical by customer name (A-Z)
      return a.customerName.localeCompare(b.customerName, undefined, { sensitivity: 'base' });
    });

    return filtered;
  }, [rows, searchQuery, statusFilter]);

  const filterCounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const searched = rows.filter((row) => (q ? row.customerName.toLowerCase().includes(q) : true));
    const all = searched.length;
    const paid = searched.filter((r) => r.isPaid).length;
    const unpaid = all - paid;
    return { all, paid, unpaid };
  }, [rows, searchQuery]);

  const askForCode = (message, retryAction) => {
    setCodePromptMessage(message || 'Enter the book code to save changes.');
    setCodeInput(getBookCode());
    setCodeError('');
    setPendingAction(() => retryAction || null);
    setCodeModalOpen(true);
  };

  const handleCodeSubmit = async (e) => {
    e.preventDefault();
    const trimmed = codeInput.trim();
    if (!trimmed) {
      setCodeError('Please enter the book code.');
      return;
    }
    setCodeChecking(true);
    setCodeError('');
    try {
      const ok = await checkBookCode(trimmed);
      if (!ok) {
        setCodeError('That code is not correct. Please try again.');
        return;
      }
      saveBookCode(trimmed);
      setCodeModalOpen(false);
      const action = pendingAction;
      setPendingAction(null);
      if (action) {
        await action();
      }
    } catch (err) {
      console.error('Code check failed:', err);
      setCodeError(err?.message || 'Could not check the code. Please try again.');
    } finally {
      setCodeChecking(false);
    }
  };

  const handleToggle = async (row) => {
    const previousValue = row.isPaid;
    const nextValue = !previousValue;
    setRowError('');
    setSavingIds((prev) => ({ ...prev, [row.id]: true }));

    const previousRows = rows;
    setRows((prev) =>
      prev.map((r) =>
        r.id === row.id
          ? { ...r, isPaid: nextValue, paidAt: nextValue ? new Date().toISOString() : null, updatedAt: new Date().toISOString() }
          : r
      )
    );

    try {
      const updated = await togglePayment(row.id, nextValue);
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...updated } : r)));

      // Show undo only after the original change has been successfully saved.
      undoIdRef.current += 1;
      showUndo({
        id: undoIdRef.current,
        rowId: row.id,
        customerName: row.customerName,
        previousIsPaid: previousValue,
        newIsPaid: nextValue,
      });
    } catch (err) {
      console.error('Toggle failed:', err);
      setRows(previousRows);
      if (isInvalidCodeError(err)) {
        clearBookCode();
        askForCode('Enter the book code to save this change.', () => handleToggle(row));
        return;
      }
      setRowError('Could not save the change. Please check your connection and try again.');
    } finally {
      setSavingIds((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
    }
  };

  const handleUndo = async () => {
    const current = undoRef.current;
    if (!current || undoBusy) return;

    const latestRows = rowsRef.current;
    const row = latestRows.find((r) => r.id === current.rowId);

    // Prevent undo from reverting an unrelated later change.
    if (!row || row.isPaid !== current.newIsPaid) {
      clearUndoTimer();
      setUndo(null);
      setRowError('This change can no longer be undone because the payment was changed again.');
      return;
    }

    if (savingIds[current.rowId]) return;

    setUndoBusy(true);
    setRowError('');
    setSavingIds((prev) => ({ ...prev, [current.rowId]: true }));

    const previousRows = rows;
    setRows((prev) =>
      prev.map((r) =>
        r.id === current.rowId
          ? {
              ...r,
              isPaid: current.previousIsPaid,
              paidAt: current.previousIsPaid ? new Date().toISOString() : null,
              updatedAt: new Date().toISOString(),
            }
          : r
      )
    );

    try {
      const updated = await togglePayment(current.rowId, current.previousIsPaid);
      setRows((prev) => prev.map((r) => (r.id === current.rowId ? { ...r, ...updated } : r)));
      clearUndoTimer();
      setUndo((u) => (u?.id === current.id ? null : u));
    } catch (err) {
      console.error('Undo failed:', err);
      setRows(previousRows);
      if (isInvalidCodeError(err)) {
        clearBookCode();
        askForCode('Enter the book code to undo this change.', () => handleUndo());
        return;
      }
      setRowError('Could not undo the change. The list was refreshed.');
      clearUndoTimer();
      setUndo((u) => (u?.id === current.id ? null : u));
      await loadMonth(selected.month, selected.year);
    } finally {
      setSavingIds((prev) => {
        const next = { ...prev };
        delete next[current.rowId];
        return next;
      });
      setUndoBusy(false);
    }
  };

  const onMonthChange = (value) => {
    const next = parseMonthKey(value);
    clearUndoTimer();
    setUndo(null);
    setRowError('');
    setBalanceModalOpen(false);
    setBalanceModalError('');
    setBalanceMessage('');
    setSelected(next);
    try {
      localStorage.setItem(SELECTED_MONTH_STORAGE_KEY, monthKey(next.month, next.year));
    } catch {
      // ignore storage errors
    }
    setMonthPickerOpen(false);
  };

  const openManage = async () => {
    setCustomerError('');
    setEditingCustomer(null);
    setEditingName('');
    setCustomerName('');
    setManageOpen(true);
    await loadCustomers();
  };

  const handleAddCustomer = async (e) => {
    e.preventDefault();
    const name = customerName.trim();
    if (name.length < 2) {
      setCustomerError('Please type the customer name.');
      return;
    }
    setCustomerBusy(true);
    setCustomerError('');
    try {
      const created = await addCustomer(name);
      try {
        await addCustomerToMonth(created.id, selected.month, selected.year);
      } catch (innerErr) {
        console.warn('Could not add customer to current month:', innerErr);
      }
      setCustomerName('');
      await loadCustomers();
      await loadMonth(selected.month, selected.year);
    } catch (err) {
      console.error('Add customer failed:', err);
      if (isInvalidCodeError(err)) {
        clearBookCode();
        askForCode('Enter the book code to add a customer.', () => handleAddCustomer({ preventDefault: () => {} }));
        return;
      }
      setCustomerError(err?.message || 'Could not add the customer.');
    } finally {
      setCustomerBusy(false);
    }
  };

  const startRename = (customer) => {
    setEditingCustomer(customer.id);
    setEditingName(customer.full_name);
    setCustomerError('');
  };

  const saveRename = async (customerId) => {
    const name = editingName.trim();
    if (name.length < 2) {
      setCustomerError('Please type the customer name.');
      return;
    }
    setCustomerBusy(true);
    setCustomerError('');
    try {
      await renameCustomer(customerId, name);
      setEditingCustomer(null);
      setEditingName('');
      await loadCustomers();
      await loadMonth(selected.month, selected.year);
    } catch (err) {
      console.error('Rename failed:', err);
      if (isInvalidCodeError(err)) {
        clearBookCode();
        askForCode('Enter the book code to save this name.', () => saveRename(customerId));
        return;
      }
      setCustomerError(err?.message || 'Could not save the name.');
    } finally {
      setCustomerBusy(false);
    }
  };

  const handleToggleActive = async (customer) => {
    const nextActive = !customer.is_active;
    setCustomerBusy(true);
    setCustomerError('');
    try {
      await setCustomerActive(customer.id, nextActive);
      if (nextActive) {
        try {
          await addCustomerToMonth(customer.id, selected.month, selected.year);
        } catch (innerErr) {
          console.warn('Could not add reactivated customer to month:', innerErr);
        }
      }
      await loadCustomers();
      await loadMonth(selected.month, selected.year);
    } catch (err) {
      console.error('Active toggle failed:', err);
      if (isInvalidCodeError(err)) {
        clearBookCode();
        askForCode('Enter the book code to change this customer.', () => handleToggleActive(customer));
        return;
      }
      setCustomerError(err?.message || 'Could not update the customer.');
    } finally {
      setCustomerBusy(false);
    }
  };

  const selectedMonthLabel = formatMonthYear(selected.month, selected.year);

  return (
    <div className="garden-bg relative min-h-screen overflow-x-hidden text-stone-800">
      {/* Subtle decorative foliage (background only) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        <svg
          className="absolute -left-10 -top-6 h-44 w-44 rotate-[-12deg] text-[#7f9a86] opacity-[0.10] sm:h-56 sm:w-56"
          viewBox="0 0 200 200"
          fill="none"
        >
          <path d="M100 20C72 48 44 72 34 108c-10 35 2 62 28 78 18 11 40 12 58 2 18-10 32-31 38-58 7-31-2-64-18-92-8-14-18-26-30-38l-10 0Z" fill="currentColor" />
          <path d="M100 32v140M100 70c-18-8-34-20-48-36M100 96c16-8 30-20 42-36M100 124c-14-6-28-16-40-30M100 146c12-6 22-14 30-26" stroke="#f6f7f3" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
        <svg
          className="absolute right-[-2.5rem] top-8 h-40 w-40 rotate-[18deg] text-[#8a9f86] opacity-[0.09] sm:h-52 sm:w-52"
          viewBox="0 0 200 200"
          fill="none"
        >
          <path d="M155 30c-10 28-28 48-48 66-24 22-52 40-72 70-10 16-14 34-10 52l8 2c10-28 30-48 52-68 24-22 50-40 68-68 10-16 14-34 10-52l-8-2Z" fill="currentColor" />
          <path d="M52 170c10-24 26-42 46-60 20-18 42-36 58-60" stroke="#f6f7f3" strokeWidth="2" strokeLinecap="round" />
          <path d="M78 132c-10-2-20-6-30-12M104 104c8-12 14-24 18-38M126 78c-12-2-24-6-34-12" stroke="#f6f7f3" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <svg
          className="absolute bottom-10 left-[-1rem] hidden h-48 w-48 rotate-[8deg] text-[#90a68f] opacity-[0.07] sm:block"
          viewBox="0 0 200 200"
          fill="none"
        >
          <path d="M40 150c18-8 34-20 48-36 16-18 28-40 46-58 16-16 36-28 58-34l2 8c-20 6-38 18-52 32-18 18-30 40-46 58-14 16-32 30-52 38l-4-8Z" fill="currentColor" />
          <path d="M58 136c2-12 6-24 12-34M88 102c-10-2-20-6-30-12M118 74c2-12 6-24 12-34" stroke="#f6f7f3" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </div>

      <div className="relative z-10 mx-auto max-w-5xl px-4 py-4 sm:px-6 sm:py-6">
        {/* Header */}
        <header className="relative z-20 mb-4 rounded-xl border border-stone-200/80 bg-white/75 px-4 py-4 shadow-[0_1px_2px_rgba(45,55,45,0.03)] backdrop-blur-sm sm:px-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2f6b4f] text-white">
                  <Leaf className="h-4 w-4" />
                </div>
                <h1 className="text-xl font-semibold tracking-tight text-stone-900 sm:text-2xl">
                  Garden Payment Book
                </h1>
              </div>
              <p className="mt-2 text-sm font-medium tracking-wide text-stone-500">
                {selectedMonthLabel}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Paid counter */}
              <div
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5"
                aria-label={`${loading ? 0 : stats.paid} paid`}
                title="Paid"
              >
                <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                <span className="text-sm font-semibold tabular-nums text-emerald-800">
                  {loading ? '—' : stats.paid}
                </span>
                <span className="text-sm text-emerald-800/90">Paid</span>
              </div>

              {/* Unpaid counter */}
              <div
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1.5"
                aria-label={`${loading ? 0 : stats.notPaid} unpaid`}
                title="Unpaid"
              >
                <AlertCircle className="h-4 w-4 text-rose-700" aria-hidden="true" />
                <span className="text-sm font-semibold tabular-nums text-rose-800">
                  {loading ? '—' : stats.notPaid}
                </span>
                <span className="text-sm text-rose-800/90">Unpaid</span>
              </div>

              {/* Month picker */}
              <div className={`relative ${monthPickerOpen ? 'z-50' : 'z-10'}`} ref={monthPickerRef}>
                <button
                  type="button"
                  onClick={() => setMonthPickerOpen((v) => !v)}
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-stone-700 shadow-sm hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f6b4f]/30"
                  aria-label="Choose month"
                  aria-haspopup="dialog"
                  aria-expanded={monthPickerOpen}
                  title="Choose month"
                >
                  <CalendarDays className="h-[18px] w-[18px]" />
                  <span className="hidden text-sm font-medium sm:inline">Month</span>
                  <ChevronDown className="h-3.5 w-3.5 text-stone-500" />
                </button>

                {monthPickerOpen && (
                  <div className="absolute right-0 z-50 mt-2 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-stone-200 bg-white p-4 shadow-lg">
                    <div className="mb-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-stone-900">Choose month</p>
                        <p className="mt-0.5 text-xs text-stone-500">View payment records for another month.</p>
                      </div>
                    </div>
                    <label className="block">
                      <span className="sr-only">Month</span>
                      <select
                        value={monthKey(selected.month, selected.year)}
                        onChange={(e) => onMonthChange(e.target.value)}
                        className="min-h-[44px] w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 focus:border-[#2f6b4f] focus:outline-none focus:ring-2 focus:ring-[#2f6b4f]/20"
                        autoFocus
                      >
                        {monthOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="mt-3 text-xs text-stone-500">
                      Selected: <span className="font-medium text-stone-700">{selectedMonthLabel}</span>
                    </p>
                  </div>
                )}
              </div>

              {/* Manage customers */}
              <button
                type="button"
                onClick={openManage}
                className="relative z-0 inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-stone-700 shadow-sm hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f6b4f]/30"
                aria-label="Manage customers"
                title="Manage customers"
              >
                <Users className="h-[18px] w-[18px]" />
              </button>
            </div>
          </div>
        </header>

        {/* Money overview */}
        <section className="mb-4 rounded-xl border border-stone-200/80 bg-white/90 px-4 py-3 shadow-[0_1px_2px_rgba(45,55,45,0.03)] sm:px-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-stone-500">Money overview</p>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-1.5" role="tablist" aria-label="Money balances">
            {[
              { key: 'main', label: 'Main account' },
              { key: 'savings', label: 'Savings pocket' },
            ].map((tab) => {
              const active = balanceTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setBalanceTab(tab.key);
                    setBalanceMessage('');
                    setBalanceModalError('');
                  }}
                  className={`inline-flex min-h-[36px] items-center rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#2f6b4f] text-white'
                      : 'bg-stone-100 text-stone-600 hover:bg-stone-200 hover:text-stone-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="mt-3 rounded-lg border border-stone-200 bg-stone-50/70 px-3.5 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
  
                {balanceLoading ? (
                  <p className="mt-1 text-sm text-stone-500">Loading balance...</p>
                ) : getActiveBalanceValue(balanceTab) !== null && getActiveBalanceValue(balanceTab) !== undefined ? (
                  <p className="mt-1 text-xl font-semibold tracking-tight text-stone-900 sm:text-2xl">
                    {formatZAR(getActiveBalanceValue(balanceTab))}
                  </p>
                ) : (
                  <p className="mt-1 text-sm font-medium text-stone-500">Balance not set</p>
                )}
              </div>

              <button
                type="button"
                onClick={openBalanceModal}
                disabled={balanceLoading}
                className="inline-flex min-h-[40px] flex-shrink-0 items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-700 shadow-sm hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f6b4f]/30 disabled:cursor-not-allowed disabled:opacity-60"
                aria-label={getActiveBalanceValue(balanceTab) !== null && getActiveBalanceValue(balanceTab) !== undefined ? `Edit ${balanceTabLabel(balanceTab).toLowerCase()} balance` : `Add ${balanceTabLabel(balanceTab).toLowerCase()} balance`}
                title={getActiveBalanceValue(balanceTab) !== null && getActiveBalanceValue(balanceTab) !== undefined ? 'Edit balance' : 'Add balance'}
              >
                <Pencil className="h-4 w-4 text-[#2f6b4f]" />
                <span>{getActiveBalanceValue(balanceTab) !== null && getActiveBalanceValue(balanceTab) !== undefined ? 'Edit' : 'Add balance'}</span>
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-stone-200 pt-3">
            <div>
              <p className="text-sm font-medium text-stone-700">Combined money</p>
              <p className="text-xs text-stone-500">
                {balance?.amount == null && balance?.savingsAmount == null
                  ? 'Both balances not set yet'
                  : balance?.amount == null
                    ? 'Main account not set (treated as R 0.00)'
                    : balance?.savingsAmount == null
                      ? 'Savings pocket not set (treated as R 0.00)'
                      : 'Main account + savings pocket'}
              </p>
            </div>
            <p className="text-base font-semibold tabular-nums text-stone-900">
              {formatZAR((balance?.amount ?? 0) + (balance?.savingsAmount ?? 0))}
            </p>
          </div>

          {balanceError && (
            <p className="mt-2 text-sm text-red-700">{balanceError}</p>
          )}
          {balanceMessage && (
            <p className="mt-2 text-sm text-emerald-700">{balanceMessage}</p>
          )}
        </section>

        {!isSupabaseConfigured && (
          <div className="mb-5">
            <MessageBox tone="warn">
              <p className="font-medium">Setup needed</p>
              <p className="mt-1 text-stone-700">The app is not connected to the database yet. Add your Supabase details in the <span className="font-mono text-xs">.env</span> file.</p>
            </MessageBox>
          </div>
        )}

        {loadError && (
          <div className="mb-5">
            <MessageBox tone="error">
              <p className="font-medium">Something went wrong</p>
              <p className="mt-1">{loadError}</p>
            </MessageBox>
          </div>
        )}

        {rowError && (
          <div className="mb-5">
            <MessageBox tone="error">
              <p>{rowError}</p>
            </MessageBox>
          </div>
        )}

        {/* Payment list */}
        <section className="rounded-xl border border-stone-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <div className="border-b border-stone-200 px-4 py-3.5 sm:px-5">
            <div className="flex items-end justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold tracking-tight text-stone-900">Customer payments</h2>
              </div>
              <p className="flex-shrink-0 text-xs text-stone-500">
                {loading ? 'Loading…' : `${stats.total} customer${stats.total === 1 ? '' : 's'}`}
              </p>
            </div>

            {/* Search + filters */}
            {!loading && rows.length > 0 && (
              <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative w-full sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search customers"
                    className="min-h-[40px] w-full rounded-lg border border-stone-300 bg-white py-2 pl-9 pr-9 text-sm text-stone-900 placeholder:text-stone-400 focus:border-[#2f6b4f] focus:outline-none focus:ring-2 focus:ring-[#2f6b4f]/15"
                    aria-label="Search customers by name"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                      aria-label="Clear search"
                      title="Clear search"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5" role="group" aria-label="Payment filter">
                  {[
                    { key: 'all', label: 'All', count: filterCounts.all },
                    { key: 'paid', label: 'Paid', count: filterCounts.paid },
                    { key: 'unpaid', label: 'Unpaid', count: filterCounts.unpaid },
                  ].map((option) => {
                    const active = statusFilter === option.key;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        onClick={() => setStatusFilter(option.key)}
                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors ${
                          active
                            ? 'bg-stone-800 text-white'
                            : 'bg-stone-100 text-stone-600 hover:bg-stone-200 hover:text-stone-900'
                        }`}
                        aria-pressed={active}
                      >
                        <span>{option.label}</span>
                        <span className={`text-xs tabular-nums ${active ? 'text-stone-300' : 'text-stone-500'}`}>
                          {option.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {loading ? (
            <div className="px-5 py-10 text-center">
              <div className="inline-flex items-center gap-3 text-sm text-stone-600">
                <span className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-stone-200 border-t-[#2f6b4f]" />
                Loading payments...
              </div>
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-base font-medium text-stone-800">No customers yet</p>
              <p className="mt-1.5 text-sm text-stone-500">
                Add your first customer to start tracking this month.
              </p>
              <button
                type="button"
                onClick={openManage}
                className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#2f6b4f] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#275a42]"
              >
                <Plus className="h-4 w-4" />
                Add a customer
              </button>
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-base font-medium text-stone-800">No customers found</p>
              <p className="mt-1.5 text-sm text-stone-500">Try a different name or filter.</p>
              {(searchQuery || statusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => { setSearchQuery(''); setStatusFilter('all'); }}
                  className="mt-4 inline-flex min-h-[40px] items-center justify-center rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
                >
                  Clear search and filters
                </button>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-stone-100">
              {visibleRows.map((row) => {
                const saving = Boolean(savingIds[row.id]);
                return (
                  <li key={row.id} className="px-4 sm:px-5">
                    <div className="flex min-h-[56px] items-center justify-between gap-4 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-medium text-stone-900">
                          {row.customerName}
                          {!row.customerIsActive && (
                            <span className="ml-2 text-xs font-normal text-stone-400">(Not active)</span>
                          )}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleToggle(row)}
                        disabled={saving}
                        className={`inline-flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f6b4f]/30 focus-visible:ring-offset-1 disabled:opacity-70 ${
                          row.isPaid
                            ? 'text-emerald-600 hover:bg-emerald-50 active:bg-emerald-100'
                            : 'text-rose-500 hover:bg-rose-50 active:bg-rose-100'
                        }`}
                        aria-label={`Mark ${row.customerName} as ${row.isPaid ? 'unpaid' : 'paid'}`}
                        aria-pressed={row.isPaid}
                        title={row.isPaid ? 'Paid (tap to change)' : 'Not paid (tap to change)'}
                      >
                        {saving ? (
                          <span
                            className={`inline-block h-6 w-6 animate-spin rounded-full border-2 border-current/20 ${
                              row.isPaid ? 'border-t-emerald-600' : 'border-t-rose-500'
                            }`}
                          />
                        ) : row.isPaid ? (
                          <CheckCircle2 className="h-7 w-7" strokeWidth={1.9} aria-hidden="true" />
                        ) : (
                          <XCircle className="h-7 w-7" strokeWidth={1.9} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <p className="mt-4 px-1 text-xs text-stone-500">
          Green means paid. Red means not paid.
        </p>
      </div>

      {/* Undo notification */}
      {undo && (
        <div className="fixed inset-x-0 bottom-4 z-40 px-4 sm:bottom-6">
          <div className="mx-auto flex w-full max-w-md items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-900 px-4 py-3 text-sm text-white shadow-lg">
            <p className="min-w-0 truncate">
              <span className="font-medium">{undo.customerName}</span>
              <span className="text-stone-300"> marked as {undo.newIsPaid ? 'paid' : 'unpaid'}</span>
            </p>
            <button
              type="button"
              onClick={handleUndo}
              disabled={undoBusy}
              className="inline-flex min-h-[36px] flex-shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold text-emerald-300 hover:bg-white/10 hover:text-emerald-200 disabled:opacity-60"
              aria-label="Undo payment change"
            >
              <RotateCcw className="h-4 w-4" />
              Undo
            </button>
          </div>
        </div>
      )}

      {/* Balance edit modal */}
      {balanceModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/30 px-4 py-6"
          role="dialog"
          aria-modal="true"
          aria-label={`Edit ${balanceTabLabel(balanceTab).toLowerCase()} balance`}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !balanceSaving) closeBalanceModal();
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-5 shadow-xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-stone-500">Money overview</p>
                <h2 className="mt-1 text-lg font-semibold text-stone-900">
                  {balanceTabLabel(balanceTab)} <span className="font-normal text-stone-500">· {selectedMonthLabel}</span>
                </h2>
                <p className="mt-1 text-sm text-stone-500">
                  {getActiveBalanceValue(balanceTab) !== null && getActiveBalanceValue(balanceTab) !== undefined
                    ? `Current balance: ${formatZAR(getActiveBalanceValue(balanceTab))}`
                    : 'No balance saved for this month yet.'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeBalanceModal}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-800"
                aria-label="Close"
                disabled={balanceSaving}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4">
              <label htmlFor="balance-amount" className="block text-sm font-medium text-stone-800">
                Amount (ZAR)
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-medium text-stone-400">R</span>
                <input
                  id="balance-amount"
                  type="text"
                  inputMode="decimal"
                  value={balanceInput}
                  onChange={(e) => {
                    setBalanceInput(e.target.value);
                    if (balanceModalError) setBalanceModalError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveBalance();
                    }
                    if (e.key === 'Escape' && !balanceSaving) closeBalanceModal();
                  }}
                  placeholder="0.00"
                  className="min-h-[44px] w-full rounded-lg border border-stone-300 bg-white py-2.5 pl-8 pr-3 text-base text-stone-900 placeholder:text-stone-400 focus:border-[#2f6b4f] focus:outline-none focus:ring-2 focus:ring-[#2f6b4f]/20"
                  autoFocus
                />
              </div>
              <p className="mt-2 text-xs text-stone-500">
                {balanceTab === 'savings'
                  ? 'Enter the amount set aside in savings. This does not change the main account balance.'
                  : 'Enter the amount currently in the main account. This is saved for this month only.'}
              </p>
            </div>

            {balanceModalError && (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {balanceModalError}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeBalanceModal}
                disabled={balanceSaving}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveBalance}
                disabled={balanceSaving}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#2f6b4f] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#275a42] disabled:opacity-60"
              >
                {balanceSaving ? 'Saving...' : 'Save balance'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Book code modal */}
      {codeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/30 p-4">
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-stone-900">Book code</h2>
                <p className="mt-1.5 text-sm text-stone-600">{codePromptMessage}</p>
              </div>
              <button
                type="button"
                onClick={() => { setCodeModalOpen(false); setPendingAction(null); }}
                className="rounded-lg p-2 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCodeSubmit} className="mt-5 space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-stone-700">Code</span>
                <input
                  type="password"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border border-stone-300 px-3 py-2.5 text-base text-stone-900 focus:border-[#2f6b4f] focus:outline-none focus:ring-2 focus:ring-[#2f6b4f]/20"
                  placeholder="Type the code"
                  autoFocus
                  autoComplete="current-password"
                />
              </label>

              {codeError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
                  {codeError}
                </div>
              )}

              <p className="text-xs text-stone-500">
                This code is saved on this device after it works.
              </p>

              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => { setCodeModalOpen(false); setPendingAction(null); }}
                  className="min-h-[44px] rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={codeChecking}
                  className="min-h-[44px] rounded-lg bg-[#2f6b4f] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#275a42] disabled:opacity-70"
                >
                  {codeChecking ? 'Checking...' : 'Save code'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manage customers modal */}
      {manageOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/30 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-stone-200 px-5 py-4 sm:px-6">
              <div>
                <h2 className="text-lg font-semibold text-stone-900">Manage customers</h2>
                <p className="mt-1 text-sm text-stone-500">Add, rename, or remove customers from the list.</p>
              </div>
              <button
                type="button"
                onClick={() => setManageOpen(false)}
                className="rounded-lg p-2 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="max-h-[calc(90vh-88px)] overflow-y-auto px-5 py-5 sm:px-6">
              {customerError && (
                <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
                  {customerError}
                </div>
              )}

              <form onSubmit={handleAddCustomer} className="mb-5 rounded-xl border border-stone-200 bg-stone-50/70 p-4">
                <label htmlFor="new-customer-name" className="block text-sm font-medium text-stone-900">
                  Add a new customer
                </label>
                <div className="mt-2 flex flex-col gap-3 sm:flex-row">
                  <input
                    id="new-customer-name"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 focus:border-[#2f6b4f] focus:outline-none focus:ring-2 focus:ring-[#2f6b4f]/20"
                    placeholder="Customer name"
                    maxLength={120}
                  />
                  <button
                    type="submit"
                    disabled={customerBusy}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#2f6b4f] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#275a42] disabled:opacity-70 sm:flex-shrink-0"
                  >
                    <Plus className="h-4 w-4" />
                    Add
                  </button>
                </div>
              </form>

              <div>
                <h3 className="text-sm font-medium text-stone-900">Customer list</h3>
                <p className="mt-1 text-xs text-stone-500">
                  “Remove from list” keeps their old payment records.
                </p>

                {customers.length === 0 ? (
                  <p className="mt-4 rounded-xl border border-dashed border-stone-300 bg-stone-50 px-4 py-8 text-center text-sm text-stone-500">
                    No customers yet.
                  </p>
                ) : (
                  <ul className="mt-3 divide-y divide-stone-100 rounded-xl border border-stone-200">
                    {customers.map((customer) => {
                      const isEditing = editingCustomer === customer.id;
                      return (
                        <li key={customer.id} className="px-4 py-3.5">
                          {isEditing ? (
                            <div className="space-y-3">
                              <label className="block">
                                <span className="mb-1.5 block text-sm font-medium text-stone-700">Customer name</span>
                                <input
                                  type="text"
                                  value={editingName}
                                  onChange={(e) => setEditingName(e.target.value)}
                                  className="min-h-[44px] w-full rounded-lg border border-stone-300 px-3 py-2.5 text-sm text-stone-900 focus:border-[#2f6b4f] focus:outline-none focus:ring-2 focus:ring-[#2f6b4f]/20"
                                  maxLength={120}
                                  autoFocus
                                />
                              </label>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => saveRename(customer.id)}
                                  disabled={customerBusy}
                                  className="min-h-[40px] rounded-lg bg-[#2f6b4f] px-3 py-2 text-sm font-medium text-white hover:bg-[#275a42] disabled:opacity-70"
                                >
                                  Save name
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { setEditingCustomer(null); setEditingName(''); }}
                                  className="min-h-[40px] rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0">
                                <p className={`truncate text-sm font-medium ${customer.is_active ? 'text-stone-900' : 'text-stone-500'}`}>
                                  {customer.full_name}
                                </p>
                                <p className="mt-0.5 text-xs text-stone-500">
                                  {customer.is_active ? 'Active' : 'Not active (hidden from new months)'}
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-2 sm:flex-shrink-0">
                                <button
                                  type="button"
                                  onClick={() => startRename(customer)}
                                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                  Rename
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleActive(customer)}
                                  disabled={customerBusy}
                                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-70 ${
                                    customer.is_active
                                      ? 'border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-50'
                                      : 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-50'
                                  }`}
                                >
                                  {customer.is_active ? <UserX className="h-3.5 w-3.5" /> : <UserCheck className="h-3.5 w-3.5" />}
                                  {customer.is_active ? 'Remove from list' : 'Put back on list'}
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setManageOpen(false)}
                  className="min-h-[44px] rounded-lg border border-stone-300 bg-white px-4 py-2.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

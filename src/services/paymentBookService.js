import { supabase } from '../lib/supabase';
import { getBookCode } from '../lib/bookCode';

function code() {
  return getBookCode();
}

export async function fetchCustomers() {
  const { data, error } = await supabase
    .from('customers')
    .select('id, full_name, is_active, created_at, updated_at')
    .order('full_name', { ascending: true });

  if (error) throw error;
  return data || [];
}

export async function fetchMonthPayments(month, year) {
  const { data, error } = await supabase
    .from('monthly_payments')
    .select(`
      id,
      customer_id,
      payment_month,
      payment_year,
      is_paid,
      paid_at,
      updated_at,
      customers (
        id,
        full_name,
        is_active
      )
    `)
    .eq('payment_month', month)
    .eq('payment_year', year);

  if (error) throw error;

  const rows = (data || []).map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    month: row.payment_month,
    year: row.payment_year,
    isPaid: row.is_paid,
    paidAt: row.paid_at,
    updatedAt: row.updated_at,
    customerName: row.customers?.full_name || 'Unknown customer',
    customerIsActive: row.customers?.is_active ?? false,
  }));

  rows.sort((a, b) => {
    if (a.customerIsActive !== b.customerIsActive) return a.customerIsActive ? -1 : 1;
    return a.customerName.localeCompare(b.customerName, undefined, { sensitivity: 'base' });
  });

  return rows;
}

export async function ensureMonthRecords(month, year) {
  const { error } = await supabase.rpc('ensure_monthly_payment_records', {
    p_month: month,
    p_year: year,
  });
  if (error) throw error;
}

export async function checkBookCode(accessCode) {
  const { data, error } = await supabase.rpc('check_book_code', {
    p_access_code: accessCode,
  });
  if (error) throw error;
  return Boolean(data);
}

export async function togglePayment(paymentId, isPaid) {
  const { data, error } = await supabase.rpc('set_payment_status', {
    p_payment_id: paymentId,
    p_is_paid: isPaid,
    p_access_code: code(),
  });
  if (error) throw error;

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error('No payment record was updated.');

  return {
    id: row.id,
    customerId: row.customer_id,
    month: row.payment_month,
    year: row.payment_year,
    isPaid: row.is_paid,
    paidAt: row.paid_at,
    updatedAt: row.updated_at,
    customerName: row.customer_name || 'Unknown customer',
    customerIsActive: row.customer_is_active ?? false,
  };
}

export async function addCustomer(fullName) {
  const { data, error } = await supabase.rpc('add_customer', {
    p_full_name: fullName,
    p_access_code: code(),
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return row;
}

export async function renameCustomer(customerId, fullName) {
  const { data, error } = await supabase.rpc('rename_customer', {
    p_customer_id: customerId,
    p_full_name: fullName,
    p_access_code: code(),
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return row;
}

export async function setCustomerActive(customerId, isActive) {
  const { data, error } = await supabase.rpc('set_customer_active', {
    p_customer_id: customerId,
    p_is_active: isActive,
    p_access_code: code(),
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return row;
}

export async function addCustomerToMonth(customerId, month, year) {
  const { error } = await supabase.rpc('add_customer_to_month', {
    p_customer_id: customerId,
    p_month: month,
    p_year: year,
    p_access_code: code(),
  });
  if (error) throw error;
}

export function isInvalidCodeError(err) {
  const msg = (err?.message || '').toLowerCase();
  return msg.includes('invalid book code');
}

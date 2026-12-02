import { createHmac, timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

export const prerender = false;

const text = (body: string, status = 200) => new Response(body, { status });

export async function POST({ request }: { request: Request }) {
  try {
    const merchantCodeEnv = import.meta.env.DUITKU_MERCHANT_CODE;
    const apiKey = import.meta.env.DUITKU_API_KEY;
    const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL;
    const serviceRoleKey = import.meta.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!merchantCodeEnv || !apiKey || !supabaseUrl || !serviceRoleKey) {
      return text('Konfigurasi server belum lengkap.', 500);
    }

    // Duitku mengirim form-urlencoded, bukan JSON
    const form = await request.formData();
    const merchantCode = String(form.get('merchantCode') ?? '');
    const amount = String(form.get('amount') ?? '');
    const orderNo = String(form.get('merchantOrderId') ?? '');
    const resultCode = String(form.get('resultCode') ?? '');
    const signature = String(form.get('signature') ?? '');
    const reference = String(form.get('reference') ?? '');
    const paymentCode = String(form.get('paymentCode') ?? '');

    if (!merchantCode || !amount || !orderNo || !signature) {
      return text('Bad Parameter', 400);
    }
    if (merchantCode !== merchantCodeEnv) {
      return text('Bad Merchant', 400);
    }

    // Verifikasi signature: HMAC-SHA256(merchantCode + amount + merchantOrderId, apiKey)
    const expected = createHmac('sha256', apiKey)
      .update(merchantCode + amount + orderNo)
      .digest('hex');

    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return text('Bad Signature', 400);
    }

    const db = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: order, error: findError } = await db
      .from('orders')
      .select('id,total,payment_status')
      .eq('order_no', orderNo)
      .maybeSingle();

    if (findError) return text('Gagal mencari pesanan.', 500);
    if (!order) return text('Pesanan tidak ditemukan.', 404);

    // Nominal harus sama dengan total di database
    if (Number(amount) !== Number(order.total)) {
      console.error('Duitku amount mismatch:', orderNo, amount, order.total);
      return text('Amount mismatch', 400);
    }

    // Sudah lunas: jangan diproses dua kali
    if (order.payment_status === 'paid') return text('OK');

    let updates: Record<string, unknown> = {
      duitku_reference: reference || null,
      payment_type: paymentCode || null,
    };

    if (resultCode === '00') {
      updates = {
        ...updates,
        payment_status: 'paid',
        status: 'paid',
        paid_at: new Date().toISOString(),
      };
    } else {
      updates = { ...updates, payment_status: 'failed', status: 'cancelled' };
    }

    const { error: updateError } = await db
      .from('orders')
      .update(updates)
      .eq('id', order.id);

    if (updateError) {
      console.error('Order payment update failed:', updateError.message);
      return text('Gagal memperbarui pesanan.', 500);
    }

    return text('OK');
  } catch (error) {
    console.error(
      'Duitku callback failed:',
      error instanceof Error ? error.message : 'Unknown error'
    );
    return text('Callback gagal diproses.', 500);
  }
}
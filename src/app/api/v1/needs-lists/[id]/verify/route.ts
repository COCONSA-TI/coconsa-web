import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth';

async function isDirectionHead(userId: string): Promise<boolean> {
  const { data: user } = await supabaseAdmin
    .from('users')
    .select('is_department_head, department:departments(code)')
    .eq('id', userId)
    .single();

  const department = Array.isArray(user?.department) ? user.department[0] : user?.department;
  return Boolean(user?.is_department_head) && department?.code === 'direccion';
}

/**
 * POST /api/v1/needs-lists/[id]/verify
 * Maneja el flujo de estado de las comprobaciones de gastos:
 * - submit: Solicitante envía la comprobación a revisión (completed -> verifying)
 * - accept: Dirección acepta la comprobación (verifying -> verified), calcula y guarda remaining_balance
 * - reject: Dirección rechaza la comprobación (verifying -> completed)
 * - reopen: Reabre una lista verificada con saldo pendiente para agregar más comprobantes (verified -> completed)
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: needsListId } = await params;
    const session = await getSession();
    
    if (!session) {
      return NextResponse.json({ success: false, error: 'No autorizado' }, { status: 401 });
    }

    const body = await request.json();
    const { action } = body as { action: 'submit' | 'accept' | 'reject' | 'reopen' };

    let newStatus = '';
    let currentStatusConditions: string[] = [];
    let message = '';

    if (action === 'submit') {
      newStatus = 'verifying';
      currentStatusConditions = ['completed'];
      message = 'Comprobantes enviados a revisión';
    } else if (action === 'accept') {
      newStatus = 'verified';
      currentStatusConditions = ['verifying'];
      message = 'Comprobación aceptada';
    } else if (action === 'reject') {
      newStatus = 'completed';
      currentStatusConditions = ['verifying'];
      message = 'Comprobación rechazada, el solicitante puede editarla';
    } else if (action === 'reopen') {
      newStatus = 'completed';
      currentStatusConditions = ['verified'];
      message = 'Lista reabierta para agregar más comprobantes';
    } else {
      return NextResponse.json({ success: false, error: 'Acción inválida' }, { status: 400 });
    }

    // Verificar que la lista existe y tiene el status esperado antes de actualizar
    const { data: currentList, error: fetchError } = await supabaseAdmin
      .from('needs_lists')
      .select('id, status, total, deposit_amount, applicant_id')
      .eq('id', needsListId)
      .single();

    if (fetchError || !currentList) {
      return NextResponse.json({ success: false, error: 'Lista no encontrada' }, { status: 404 });
    }

    // Enviar y reabrir le toca al solicitante; aceptar y rechazar, a Dirección o a un admin
    const isAllowed = action === 'submit' || action === 'reopen'
      ? currentList.applicant_id === session.userId
      : session.role === 'admin' || await isDirectionHead(session.userId);

    if (!isAllowed) {
      return NextResponse.json({
        success: false,
        error: 'No tienes permiso para realizar esta acción en la comprobación',
      }, { status: 403 });
    }

    if (!currentStatusConditions.includes(currentList.status)) {
      return NextResponse.json({
        success: false,
        error: `No se puede realizar esta acción. El estado actual de la lista es '${currentList.status}'.`,
      }, { status: 409 });
    }

    // Para "accept", calcular y guardar el remaining_balance
    if (action === 'accept') {
      const { data: proofs } = await supabaseAdmin
        .from('expense_proofs')
        .select('amount')
        .eq('needs_list_id', needsListId);

      const totalEntregado = currentList.deposit_amount !== null && currentList.deposit_amount !== undefined
        ? Number(currentList.deposit_amount)
        : (currentList.total || 0);
      const totalComprobado = proofs?.reduce((sum: number, p: { amount: number }) => sum + Number(p.amount), 0) || 0;
      const remainingBalance = Math.round((totalEntregado - totalComprobado) * 100) / 100;

      const { error: updateError } = await supabaseAdmin
        .from('needs_lists')
        .update({
          status: newStatus,
          remaining_balance: remainingBalance,
          updated_at: new Date().toISOString(),
        })
        .eq('id', needsListId);

      if (updateError) {
        console.error('Error al actualizar estado de comprobación (accept):', updateError);
        return NextResponse.json({ success: false, error: 'Error al cambiar el estado: ' + updateError.message }, { status: 500 });
      }

      return NextResponse.json({
        success: true,
        message,
        remaining_balance: remainingBalance,
      });
    }

    // Para "reopen", limpiar el remaining_balance
    const updateData: Record<string, unknown> = {
      status: newStatus,
      updated_at: new Date().toISOString(),
    };
    if (action === 'reopen') {
      updateData.remaining_balance = null;
    }

    const { error: updateError } = await supabaseAdmin
      .from('needs_lists')
      .update(updateData)
      .eq('id', needsListId);

    if (updateError) {
      console.error('Error al actualizar estado de comprobación:', updateError);
      return NextResponse.json({ success: false, error: 'Error al cambiar el estado: ' + updateError.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, message });
  } catch (error) {
    return NextResponse.json({ success: false, error: 'Error interno del servidor' }, { status: 500 });
  }
}

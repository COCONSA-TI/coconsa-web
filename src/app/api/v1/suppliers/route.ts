import { NextResponse } from 'next/server';
import { requireSupplierCatalogAccess, requireSupplierCreation } from '@/lib/api-auth';
import { supabaseAdmin } from '@/lib/supabase/server';
import { z } from 'zod';

// Código de PostgreSQL para una restricción única violada (suppliers.rfc)
const UNIQUE_VIOLATION = '23505';

// Esquema de validación usando Zod (buenas prácticas)
const supplierSchema = z.object({
  commercial_name: z.string().min(2, 'El nombre comercial requiere al menos 2 caracteres'),
  social_reason: z.string().min(2, 'La razón social requiere al menos 2 caracteres'),
  rfc: z.string().trim().min(3, 'El RFC o identificador es requerido').max(50, 'El RFC no puede exceder 50 caracteres').toUpperCase(),
  address: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  clabe: z.string().min(4, 'La CLABE o identificador es requerido').max(30, 'La CLABE no puede exceder 30 caracteres'),
  bank: z.string().min(2, 'El nombre del banco es requerido'),
  contact: z.string().nullable().optional(),
  category: z.string().min(2, 'La categoría es requerida'),
  cover_image_url: z.string().nullable().optional(),
});

export async function GET(request: Request) {
  const { error: authError } = await requireSupplierCatalogAccess();
  if (authError) return authError;

  const { searchParams } = new URL(request.url);
  const search = searchParams.get('search');

  try {
    let query = supabaseAdmin
      .from('suppliers')
      .select('*')
      .order('commercial_name', { ascending: true });

    if (search) {
      query = query.or(`commercial_name.ilike.%${search}%,rfc.ilike.%${search}%,category.ilike.%${search}%`);
    }

    const { data: suppliers, error } = await query;

    if (error) {
      console.error('[Suppliers GET] Error:', error);
      return NextResponse.json({ error: 'Error al obtener proveedores' }, { status: 500 });
    }

    return NextResponse.json({ success: true, suppliers });
  } catch (error) {
    return NextResponse.json({ error: 'Error inesperado' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const { error: authError } = await requireSupplierCreation();
  if (authError) return authError;

  try {
    const body = await request.json();
    
    // Sanitización y validación con Zod
    const validatedData = supplierSchema.parse(body);

    // Solo alta: un RFC existente se rechaza para que nadie sobrescriba la CLABE de otro proveedor.
    // Los cambios se hacen con PUT /suppliers/[id], restringido a administradores y jefes.
    const { data: supplier, error } = await supabaseAdmin
      .from('suppliers')
      .insert(validatedData)
      .select()
      .single();

    if (error?.code === UNIQUE_VIOLATION) {
      return NextResponse.json({
        error: 'Ya existe un proveedor con ese RFC. Para cambiar sus datos, pide a un administrador o jefe de departamento que lo edite.'
      }, { status: 409 });
    }

    if (error) {
      console.error('[Suppliers POST] Insert error:', error);
      // Extraer error si se viola alguna restricción de base de datos extra
      return NextResponse.json({ error: 'Error al guardar el proveedor. ' + error.message }, { status: 500 });
    }

    return NextResponse.json({ 
      success: true, 
      message: 'Proveedor guardado exitosamente',
      supplier 
    }, { status: 201 });

  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ 
        error: 'Error de validación de datos', 
        details: (error as any).errors.map((e: any) => e.message) 
      }, { status: 400 });
    }
    
    console.error('[Suppliers POST] Inesperado:', error);
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 });
  }
}

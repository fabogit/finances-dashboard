import { Payee } from '@prisma/client';
import { PayeeResponse } from './dto/payee-response.dto.js';

/** The response of a payee, field by field rather than the row. */
export function toPayeeResponse(payee: Payee): PayeeResponse {
  return {
    id: payee.id,
    name: payee.name,
    defaultCategoryId: payee.defaultCategoryId,
    createdAt: payee.createdAt.toISOString(),
    updatedAt: payee.updatedAt.toISOString(),
  };
}

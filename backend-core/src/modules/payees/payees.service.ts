import { Injectable } from '@nestjs/common';
import { toNameKey } from '../../common/name-key.js';
import { CreatePayeeDto } from './dto/create-payee.dto.js';
import { PayeeResponse } from './dto/payee-response.dto.js';
import { UpdatePayeeDto } from './dto/update-payee.dto.js';
import { toPayeeResponse } from './payee.mapper.js';
import {
  payeeBusy,
  PayeeBusyError,
  PayeeMissingError,
  payeeNameTaken,
  PayeeNameTakenError,
  payeeNotFound,
  unknownDefaultCategory,
} from './payees.errors.js';
import { PayeesRepository } from './payees.repository.js';

/**
 * The rules of the payees (rules-payees.md § Payees): names unique per user
 * and a default category of the user. Errors leave as HTTP exceptions with a
 * stable code.
 */
@Injectable()
export class PayeesService {
  constructor(private readonly payees: PayeesRepository) {}

  /** Every payee of the user, by name ignoring case. */
  async list(): Promise<PayeeResponse[]> {
    return (await this.payees.findAll()).map(toPayeeResponse);
  }

  async create(dto: CreatePayeeDto): Promise<PayeeResponse> {
    await this.checkCategory(dto.defaultCategoryId);
    try {
      return toPayeeResponse(
        await this.payees.create({
          name: dto.name,
          nameKey: toNameKey(dto.name),
          defaultCategoryId: dto.defaultCategoryId ?? null,
        }),
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /** Renames a payee, or sets or clears its default category. */
  async update(id: string, dto: UpdatePayeeDto): Promise<PayeeResponse> {
    const payee = await this.payees.find(id);
    if (!payee) throw payeeNotFound();
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) return toPayeeResponse(payee);
    await this.checkCategory(dto.defaultCategoryId);
    try {
      return toPayeeResponse(
        await this.payees.update(id, {
          name: dto.name,
          nameKey: dto.name === undefined ? undefined : toNameKey(dto.name),
          defaultCategoryId: dto.defaultCategoryId,
        }),
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /** 422 for a default category the user does not have (D-143). */
  private async checkCategory(id: string | null | undefined): Promise<void> {
    if (id && !(await this.payees.hasCategory(id))) {
      throw unknownDefaultCategory();
    }
  }
}

/** The HTTP answer to a domain error of the repository; anything else as it is. */
function translate(error: unknown): unknown {
  if (error instanceof PayeeNameTakenError) return payeeNameTaken();
  if (error instanceof PayeeMissingError) return payeeNotFound();
  if (error instanceof PayeeBusyError) return payeeBusy();
  return error;
}
